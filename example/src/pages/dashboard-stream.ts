import { customElement } from 'aurelia';
import type { Context } from 'hono';
import template from './dashboard.html';
import { DashboardPage } from './dashboard';
import { DashboardService } from '../services/dashboard-service';
import type { ActivityItem } from '../data';

/**
 * Test/demo gate for the deferred audit chunk. The timer keeps the public route
 * self-contained in a browser; tests can release the chunk deterministically.
 */
export const deferredAuditControl = {
  release: (): void => {},
};

@customElement({ name: 'dashboard-stream-page', template })
export class DeferredDashboardPage extends DashboardPage {
  public static async loader(c: Context) {
    const dashboardService = new DashboardService(c.env?.DB);
    const data = await dashboardService.getMetrics();

    const deferredAudit = new Promise<ActivityItem[]>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(data.activity);
      };
      timer = setTimeout(finish, 250);
      deferredAuditControl.release = finish;
    });

    return {
      stats: data.stats,
      activity: data.activity,
      deferredAudit,
      user: c.get('user') ?? null,
      role: c.get('role') ?? null,
    };
  }
}
