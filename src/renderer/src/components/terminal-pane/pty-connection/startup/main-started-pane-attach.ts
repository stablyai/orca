import { useAppStore } from '@/store'
import { takeMainStartedPaneView } from '@/store/terminals/tabs/creation/main-started-pane-view'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Attaching to a terminal main started seeds what the pane's own spawn would have shown. */
export function applyMainStartedPaneView(session: ConnectPanePtySession): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  session.windowSpawnFencedByMainStart = false
  const view = takeMainStartedPaneView(session.cacheKey)
  if (!view) {
    return
  }
  session.mainStartedPaneView = view
  // A late attach must not undo what the agent's hook already reported for this new pane.
  if (!useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)) {
    session.applyInitialAgentStatus()
  }
}
