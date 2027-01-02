import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { trackCommandCodeTurnStatus } from '../../agent-completion/command-code/command-code-turn-status'

export type CommandCodePaneStatus = {
  seedCommandCodeOutputWorkingStatus: (prompt: string) => void
  releaseCommandCodeDoneSettleExecutor: () => void
  scheduleCommandCodeOutputDoneStatus: (prompt: string) => void
}

type CommandCodePaneStatusSession = PaneSessionBase &
  CommandCodePaneStatus &
  Pick<ConnectPanePtySession, 'getAuthoritativePaneAgent' | 'resolveCurrentAgentStatusRouting'>

export function bindCommandCodeOutputStatus(session: CommandCodePaneStatusSession): void {
  const turnStatus = trackCommandCodeTurnStatus({
    paneKey: session.cacheKey,
    tabId: session.deps.tabId,
    paneId: session.pane.id,
    getOwnerAgent: () => session.getAuthoritativePaneAgent(),
    resolveRouting: () => session.resolveCurrentAgentStatusRouting()
  })
  session.seedCommandCodeOutputWorkingStatus = turnStatus.onWorking
  session.scheduleCommandCodeOutputDoneStatus = turnStatus.onDone
  session.releaseCommandCodeDoneSettleExecutor = turnStatus.release
}
