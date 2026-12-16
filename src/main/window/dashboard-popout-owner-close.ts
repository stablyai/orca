import type { BrowserWindow } from 'electron'
import { appWindowOfKind } from './app-window-registry'

/** The Agent Dashboard's pop-out, or the Bots board's: one companion window each, same chrome. */
export type DashboardPopoutKind = 'agents' | 'bots'

export const DASHBOARD_POPOUT_WINDOW_KINDS = { agents: 'dashboard', bots: 'botDashboard' } as const

// Kept apart from the pop-out factory so the startup quit path closes pop-outs without loading window creation.
// A quit, or the owning main window closing, takes a pop-out along; that is not the user's choice.
export const ownerClosedDashboardPopouts = new WeakSet<BrowserWindow>()

/** Live pop-out of one board, or null. */
function getDashboardPopoutWindow(kind: DashboardPopoutKind = 'agents'): BrowserWindow | null {
  return appWindowOfKind(DASHBOARD_POPOUT_WINDOW_KINDS[kind])
}

/** Close one board's pop-out; with no kind, both, as the owning main window closes. Not a user close. */
export function closeDashboardPopout(kind?: DashboardPopoutKind): void {
  for (const each of kind ? [kind] : (['agents', 'bots'] as const)) {
    const window = getDashboardPopoutWindow(each)
    if (window) {
      ownerClosedDashboardPopouts.add(window)
      window.close()
    }
  }
}
