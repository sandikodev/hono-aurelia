import { customElement, resolve, type ICustomElementViewModel } from 'aurelia';
import type { Context } from 'hono';
import type { HistorySnapshotHook } from '@hono/aurelia/client';
import template from './dashboard.html';
import { DashboardService } from '../services/dashboard-service';
import type { DashboardStats, ActivityItem } from '../data';

export interface DashboardLiveSnapshot {
  readonly sequence: number;
  readonly generatedAt: string;
  readonly stats: DashboardStats;
  readonly activityCount: number;
}

@customElement({ name: 'dashboard-page', template })
export class DashboardPage implements ICustomElementViewModel {
  public static readonly title = 'Telemetry Dashboard - Aurelia 2 SSR';

  public static async loader(c: Context) {
    const dashboardService = new DashboardService(c.env?.DB);
    const data = await dashboardService.getMetrics();
    return {
      stats: data.stats,
      activity: data.activity,
      user: c.get('user') ?? null,
      role: c.get('role') ?? null,
    };
  }

  private readonly dashboardService = resolve(DashboardService);
  public stats: DashboardStats = {
    title: 'Production Metrics',
    views: 0,
    posts: 0,
    engagement: 0,
  };
  public activity: ActivityItem[] = [];
  public user: { name?: string; email?: string } | null = null;
  public role: string | null = null;
  public loading = false;
  public error = '';
  public filter = 'all';
  public liveStatus = 'Live stream idle';
  public deferredStatus = 'Deferred audit pending';

  /** Per-history-entry UI state captured by @hono/aurelia's navigator contract. */
  public snapshot: HistorySnapshotHook = {
    capture: () => ({ filter: this.filter }),
    restore: (value) => {
      const state = value as { filter?: unknown } | null | undefined;
      if (state && typeof state.filter === 'string') {
        this.filter = state.filter;
      }
    },
  };

  private deferredAuditValue: Promise<ActivityItem[]> | null = null;

  /** Hydrated from the `["$p", id]` marker and settled by observeDeferredHydration(). */
  public get deferredAudit(): Promise<ActivityItem[]> | null {
    return this.deferredAuditValue;
  }

  public set deferredAudit(value: Promise<ActivityItem[]> | null) {
    this.deferredAuditValue = value;
    if (typeof window === 'undefined' || !value || typeof value.then !== 'function') return;
    this.deferredStatus = 'Deferred audit streaming';
    void value.then(
      (items) => {
        if (Array.isArray(items)) {
          this.activity = items;
          this.deferredStatus = 'Deferred audit applied';
        }
      },
      () => {
        this.deferredStatus = 'Deferred audit failed';
      }
    );
  }

  public get visibleActivity(): ActivityItem[] {
    return this.filter === 'all'
      ? this.activity
      : this.activity.filter((item) => item.type === this.filter);
  }

  /** Called by the client SSE subscription from client.ts. */
  public applyLiveSnapshot(snapshot: DashboardLiveSnapshot): void {
    this.liveStatus = `Snapshot ${snapshot.sequence} at ${snapshot.generatedAt}`;
  }

  public async refresh(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      const data = await this.dashboardService.getMetrics();
      if (data.stats) this.stats = data.stats;
      if (data.activity) this.activity = data.activity;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  public getPillClass(type?: string): string {
    if (type === 'post') return 'pill-post';
    if (type === 'like') return 'pill-like';
    return 'pill-comment';
  }
}
