import { useAppStore } from '@/store'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/**
 * Attaching to the terminal main launched a window tab's agent in seeds its working status, as the
 * pane's own start would: after a remount or a reload too, unless the agent already reported one.
 */
export function seedMainLaunchStatus(session: ConnectPanePtySession, ptyId: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const state = useAppStore.getState()
  const published = state.terminalPaneLaunchStatusesByPaneKey[session.cacheKey]
  if (!published || published.ptyId !== ptyId || state.agentStatusByPaneKey.get(session.cacheKey)) {
    return
  }
  session.mainLaunchFacts = { initialAgentStatus: published.status }
  session.applyInitialAgentStatus()
}
