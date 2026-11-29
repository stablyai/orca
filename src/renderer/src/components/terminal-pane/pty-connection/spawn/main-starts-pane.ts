import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { paneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'

/** Whether main starts this pane's terminal: a layout-owner build, and main owns the workspace. */
export function mainStartsPane(session: {
  deps: ConnectPanePtySession['deps']
  cacheKey?: string
  runtimeEnvironmentId?: string | null
}): boolean {
  return (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    !session.runtimeEnvironmentId &&
    // Main handed a twin's start back: the window starts it as today from then on.
    (session.cacheKey === undefined || paneStartOwner(session.cacheKey) !== 'window') &&
    !runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  )
}

/** A window tab main was asked to start: its view only attaches, whatever its captured startup. */
export function mainRunsPaneStart(paneKey: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const owner = paneStartOwner(paneKey)
  return owner === 'asking' || owner === 'main'
}

/** A hidden pane's start through main waits for its first view, as a hidden agent resume does (#29459). */
export function startMainPaneOnFirstView(session: ConnectPanePtySession, start: () => void): void {
  session.mainPaneStartOnReveal = () => {
    session.mainPaneStartOnReveal = null
    start()
  }
}
