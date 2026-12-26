import { useAppStore } from '@/store/index'
import type { RecognizedAgentProcess } from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { resolveCompatibleAgentTypeForOwner } from '../../../../../../shared/agent-status/title/agent-title-owner'
import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type ConfirmedProcessExitRowRetireSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'deferredCommandFinishedStatusDrop'
    | 'dropCommandFinishedStatusIfSameTurn'
    | 'deferredConfirmedShellReconcile'
    | 'reconcileEndedProcessIfPaneQuiet'
    | 'settleDeferredCommandFinishedStatusDrop'
  >

/** Retire confirmed process exits even without OSC command marks, as in cmd.exe/Git Bash, which cannot arm a 133;D drop. */
export function retireLiveAgentRowOnConfirmedProcessExit(
  session: ConfirmedProcessExitRowRetireSession,
  exited: RecognizedAgentProcess
): void {
  const ptyId = session.transport.getPtyId()
  // Why: an armed 133;D drop owns its own confirming read, and a remote pane's host owns its rows.
  if (session.deferredCommandFinishedStatusDrop || !ptyId || isRemoteExecutionHostPtyId(ptyId)) {
    return
  }
  const entry = useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)
  if (
    !entry ||
    resolveCompatibleAgentTypeForOwner(entry.agentType, exited.agent) !== exited.agent
  ) {
    return
  }
  const armedAcceptedStatusSeq = entry.acceptedStatusSeq
  session.deferredCommandFinishedStatusDrop = () =>
    session.dropCommandFinishedStatusIfSameTurn(entry)
  session.deferredConfirmedShellReconcile = () =>
    session.reconcileEndedProcessIfPaneQuiet(armedAcceptedStatusSeq)
  // Why: a pane whose owner process the host can verify keeps the host's decision.
  session.settleDeferredCommandFinishedStatusDrop({ processExitConfirmed: true })
}
