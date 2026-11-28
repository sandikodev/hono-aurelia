import { createClientHydrator, subscribeLive, type HistorySnapshotHook } from '@hono/aurelia/client';
import { observeDeferredHydration } from '@aureliajs/ssr/client';
import type { DashboardLiveSnapshot } from './pages/dashboard';

interface DashboardClientApi {
  snapshot?: HistorySnapshotHook;
  applyLiveSnapshot(snapshot: DashboardLiveSnapshot): void;
}

const SNAPSHOT_KEY = 'aurelia:example:snapshot';

async function startLiveStream(instance: DashboardClientApi): Promise<void> {
  const token = new URLSearchParams(window.location.search).get('token');
  const url = new URL('/api/dashboard/stream', window.location.origin);
  if (token) url.searchParams.set('token', token);

  try {
    const controller = await subscribeLive<DashboardLiveSnapshot>(url, (message) => {
      instance.applyLiveSnapshot(message.data);
    });
    window.addEventListener('pagehide', () => controller.close(), { once: true });
  } catch (error) {
    // A missing or invalid token is expected on anonymous pages; hydration
    // must never depend on the telemetry stream being reachable.
    console.warn('[aurelia-example] telemetry stream unavailable', error);
  }
}

function wireDashboard(instance: DashboardClientApi): void {
  const hook = instance.snapshot;
  if (hook) {
    const state = (window.history.state ?? {}) as Record<string, unknown>;
    if (state[SNAPSHOT_KEY] !== undefined) {
      try {
        hook.restore(state[SNAPSHOT_KEY]);
      } catch {
        // Corrupt history state must not block hydration.
      }
    }
    window.addEventListener('pagehide', () => {
      try {
        const currentState = (window.history.state ?? {}) as Record<string, unknown>;
        window.history.replaceState(
          { ...currentState, [SNAPSHOT_KEY]: hook.capture() },
          ''
        );
      } catch {
        // Storage / history restrictions must not break navigation.
      }
    });
  }

  void startLiveStream(instance);
}

async function hydrate(): Promise<void> {
  const dataEl = document.getElementById('__AURELIA_SSR_DATA__');
  if (!dataEl) return;
  let componentName = '';
  try {
    const parsed = JSON.parse(dataEl.textContent || '{}');
    componentName = parsed.component;
  } catch {}

  if (componentName === 'dashboard-page' || componentName === 'dashboard-stream-page') {
    const { DashboardPage } = await import('./pages/dashboard');
    const { DeferredDashboardPage } = await import('./pages/dashboard-stream');
    const instance = (await createClientHydrator({
      components: [DashboardPage, DeferredDashboardPage],
    })) as DashboardClientApi | null;
    if (instance) wireDashboard(instance);
    return;
  } else if (componentName === 'post-detail-page') {
    const { PostDetailPage } = await import('./pages/post-detail');
    await createClientHydrator({ components: [PostDetailPage] });
  } else if (componentName === 'home-page') {
    const { HomePage } = await import('./pages/home');
    await createClientHydrator({ components: [HomePage] });
  }
}

if (typeof window !== 'undefined') {
  // Settles late `data-au-deferred` chunks produced by /dashboard/stream and
  // /dashboard?stream=1. The built-in hydrator also observes; our handle keeps
  // the demo cleanup explicit for the page lifetime.
  const stopDeferred = observeDeferredHydration(document);
  window.addEventListener('pagehide', stopDeferred, { once: true });

  const schedule = () => {
    if ('requestIdleCallback' in window) {
      (window as any).requestIdleCallback(hydrate);
    } else {
      setTimeout(hydrate, 10);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule, { once: true });
  } else {
    schedule();
  }
}
