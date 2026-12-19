import type { DesktopAppRestartResult } from '../../../shared/app-lifecycle/launch/desktop-app-restart-result'

// Registered by the desktop main process; orcad has no app to relaunch and leaves it unset.
let restartDesktopApp: (() => Promise<DesktopAppRestartResult>) | null = null

export function setDesktopAppRestarter(restarter: () => Promise<DesktopAppRestartResult>): void {
  restartDesktopApp = restarter
}

/** Quits and relaunches this desktop app the way Settings does, from the installed bundle. */
export async function requestDesktopAppRestart(): Promise<DesktopAppRestartResult> {
  if (!restartDesktopApp) {
    return { restarting: false, reason: 'no-desktop' }
  }
  return restartDesktopApp()
}
