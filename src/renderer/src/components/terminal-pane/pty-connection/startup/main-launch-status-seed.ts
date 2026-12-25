import { useAppStore } from '@/store'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PtyPaneStartup } from './pty-pane-startup'

export type MainLaunchStatusSeed = {
  mainLaunchFacts?: NonNullable<PtyPaneStartup>
}

type MainLaunchStatusSeedSession = MainLaunchStatusSeed &
  Pick<ConnectPanePtySession, 'cacheKey' | 'applyInitialAgentStatus'>

/**
 * Attaching to the terminal main launched a window tab's agent in seeds its working status, as the
 * pane's own start would: after a remount or a reload too, unless the agent already reported one.
 */
export function seedMainLaunchStatus(session: MainLaunchStatusSeedSession, ptyId: string): void {
  const state = useAppStore.getState()
  const published = state.terminalPaneLaunchStatusesByPaneKey[session.cacheKey]
  if (!published || published.ptyId !== ptyId || state.agentStatusByPaneKey.get(session.cacheKey)) {
    return
  }
  session.mainLaunchFacts = { initialAgentStatus: published.status }
  session.applyInitialAgentStatus()
}
