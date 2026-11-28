/**
 * Hono + Aurelia 2 SSR Reference Implementation
 *
 * Demonstrates idiomatic, zero-boilerplate meta-framework composition:
 * - Real Aurelia 2 component server-side rendering
 * - Thin @hono/aurelia route & action adapters (aurelia + aureliaAction)
 * - Validated public/private configuration via defineEnv()
 * - SSE telemetry snapshots via aureliaStream() with abort-safe cleanup
 * - Opt-in deferred SSR streaming for the audit trail
 * - Clean static asset streaming via universal staticAssets middleware
 * - Composable Hono auth middleware (requireAuth)
 * - Scoped aureliaDefaults middleware with streaming & opt-in dataEndpoint
 * - Automated client-side hydration via createClientHydrator
 * - Production-hardened HTTP security headers and Agentic Resource Discovery
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { aurelia, aureliaAction, aureliaRenderer, aureliaStream } from '@hono/aurelia';
import { defineEnv, type EnvValues } from '@hono/aurelia/server';
import { staticAssets } from './static';
import { DashboardService } from './services/dashboard-service';
import styleText from '../public/style.css' with { type: 'text' };
import llmsTxt from '../public/llms.txt' with { type: 'text' };
import ardJson from '../public/.well-known/ard.json';

// Clean Canonical Aurelia 2 Page Components
import { HomePage } from './pages/home';
import { PostDetailPage } from './pages/post-detail';
import { DashboardPage } from './pages/dashboard';
import { DeferredDashboardPage } from './pages/dashboard-stream';

/**
 * Environment contract. `TELEMETRY_TOKEN` stays private: we deliberately use
 * resolve() instead of the built-in middleware so the secret never lands in
 * `c.var`, which is the default SSR render context and would otherwise be
 * serialized into the hydration payload.
 */
const envSchema = {
  PUBLIC_APP_TITLE: { type: 'string', default: 'Hono + Aurelia 2 SSR' },
  TELEMETRY_TOKEN: { type: 'string', required: false },
} as const;

const envContract = defineEnv(envSchema);

export type AppEnv = {
  Bindings: {
    DB?: any;
    TELEMETRY_TOKEN?: string;
    PUBLIC_APP_TITLE?: string;
  };
  Variables: {
    user: { id: string; email: string; name: string } | null;
    role: string | null;
  };
};

type ResolvedAppEnv = EnvValues<typeof envSchema>;

/** Test-visible instrumentation for the abort-cleanup contract. */
export const telemetryDiagnostics = {
  activeStreams: 0,
  cleanups: 0,
};

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

interface DashboardSnapshot {
  readonly sequence: number;
  readonly generatedAt: string;
  readonly stats: Awaited<ReturnType<DashboardService['getMetrics']>>['stats'];
  readonly activityCount: number;
}

/** Periodic audit snapshots. `finally` runs on abort via aureliaStream's iterator return(). */
async function* dashboardSnapshots(c: Context<AppEnv>, intervalMs: number) {
  const signal = c.req.raw.signal;
  const dashboardService = new DashboardService(c.env?.DB);
  let sequence = 0;

  telemetryDiagnostics.activeStreams++;
  try {
    for (;;) {
      const metrics = await dashboardService.getMetrics();
      const snapshot: DashboardSnapshot = {
        sequence: ++sequence,
        generatedAt: new Date().toISOString(),
        stats: metrics.stats,
        activityCount: metrics.activity.length,
      };
      yield { event: 'snapshot', id: sequence, data: snapshot };

      if (signal.aborted) return;
      await new Promise<void>((resolve) => {
        const onAbort = (): void => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, intervalMs);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  } finally {
    telemetryDiagnostics.activeStreams--;
    telemetryDiagnostics.cleanups++;
  }
}

const app = new Hono<AppEnv>();

// Universal Hardened Security Headers Middleware
app.use('*', async (c, next) => {
  await next();
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  c.res.headers.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  // Public configuration only; the private half is never serialized.
  c.res.headers.set('X-App-Title', envContract.resolve(c).public.PUBLIC_APP_TITLE);
});

// Favicon route
app.get('/favicon.ico', (c) => {
  const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#c81b66"/><text x="50" y="65" font-size="50" text-anchor="middle" fill="#ffffff" font-family="system-ui, sans-serif" font-weight="bold">Au</text></svg>`;
  return c.body(faviconSvg, 200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': 'public, max-age=86400',
  });
});

// Agentic Resource Discovery & LLMs endpoints
app.get('/llms.txt', (c) => {
  return c.text(llmsTxt, 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
  });
});

app.get('/.well-known/ard.json', (c) => {
  return c.json(ardJson, 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
  });
});

// Universal zero-copy static asset streaming (Cloudflare Workers ASSETS binding or Bun zero-copy I/O)
app.use('*', staticAssets());

// Aurelia SSR Renderer Middleware (matching @hono/react-renderer mental model)
app.use(
  '*',
  aureliaRenderer<AppEnv>({
    document: {
      cssBundle: false, // Inlined below for 0ms render-blocking LCP!
      jsBundle: '/client.js',
      head: [
        `<style>/* Critical inlined styles for 0ms render-blocking LCP */\n${styleText}</style>`,
        '<meta name="description" content="Production-ready Canonical Hono + Aurelia 2 SSR Reference Architecture running on Cloudflare Workers edge runtime with D1 persistence." />',
        '<meta name="theme-color" content="#08090d" />',
        '<link rel="icon" type="image/svg+xml" href="/favicon.ico" />',
        '<link rel="ard" type="application/json" href="/.well-known/ard.json" />',
        '<meta property="og:type" content="website" />',
        '<meta property="og:site_name" content="Aurelia 2 SSR" />',
        '<meta property="og:title" content="Hono + Aurelia 2 SSR Reference Architecture" />',
        '<meta property="og:description" content="Production-ready Canonical Hono + Aurelia 2 SSR Reference Architecture running on Cloudflare Workers edge runtime with D1 persistence." />',
      ].join('\n    '),
    },
    streaming: true,
    dataEndpoint: true,
  })
);

// Idiomatic Hono session resolution middleware
app.use('*', async (c, next) => {
  const configured: ResolvedAppEnv['TELEMETRY_TOKEN'] = envContract.resolve(c).values.TELEMETRY_TOKEN;
  const token =
    c.req.query('token') || c.req.header('Authorization')?.replace(/^Bearer\s+/i, '');
  // Fail closed: no configured token means no privileged session, and no
  // hardcoded credential can ever unlock the telemetry surface.
  if (configured && token && token === configured) {
    c.set('user', { id: 'usr_1', email: 'operator@aureliajs.dev', name: 'Operator' });
    c.set('role', 'owner');
  }
  await next();
});

// Composable Hono auth guard middleware
const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.get('user')) {
    return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  }
  await next();
  return;
});

// Stream guard keeps the same fail-closed contract and additionally reports
// misconfiguration explicitly: 503 when unconfigured, 401 when unauthenticated.
const requireTelemetry = createMiddleware<AppEnv>(async (c, next) => {
  const configured: ResolvedAppEnv['TELEMETRY_TOKEN'] = envContract.resolve(c).values.TELEMETRY_TOKEN;
  if (!configured) {
    return c.json(
      { error: 'Service Unavailable', message: 'Telemetry stream is not configured' },
      503
    );
  }
  if (!c.get('user')) {
    return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  }
  await next();
  return;
});

// --- Clean Declarative Aurelia 2 SSR & Action Routes ---
app.get('/', aurelia(HomePage));
app.get('/posts/:slug', aurelia(PostDetailPage));
app.post('/posts/:slug', aureliaAction(PostDetailPage));

const classicDashboard = aurelia<AppEnv>(DashboardPage);
const streamedDashboard = aurelia<AppEnv>({
  component: DeferredDashboardPage,
  title: 'Telemetry Dashboard (Streamed) - Aurelia 2 SSR',
  streaming: true,
});
app.get('/dashboard/stream', requireAuth, streamedDashboard);
// `?stream=1` opts into deferred audit streaming; plain /dashboard stays identical.
app.get('/dashboard', requireAuth, (c) =>
  c.req.query('stream') === '1' ? streamedDashboard(c) : classicDashboard(c)
);

// Standard JSON API Endpoints
app.get('/api/posts', async (c) => {
  const postService = new (await import('./services/post-service')).PostService(c.env?.DB);
  return c.json(await postService.getPosts());
});
app.get('/api/dashboard/stats', requireAuth, async (c) => {
  const dashboardService = new (await import('./services/dashboard-service')).DashboardService(c.env?.DB);
  return c.json(await dashboardService.getMetrics());
});
app.get('/api/dashboard/stream', requireTelemetry, (c) => {
  const intervalMs = boundedInt(c.req.query('intervalMs'), 500, 50, 5000);
  const heartbeatMs = boundedInt(c.req.query('heartbeatMs'), 15_000, 50, 60_000);
  return aureliaStream(() => dashboardSnapshots(c, intervalMs), {
    heartbeatMs,
    signal: c.req.raw.signal,
  })(c);
});
app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

const port = parseInt(process.env.PORT || '3000', 10);

if (process.env.NODE_ENV !== 'test' && import.meta.main) {
  console.log(`[hono-aurelia] SSR example listening on http://localhost:${port}`);
}

export { app };
export default {
  port,
  fetch: app.fetch,
};
