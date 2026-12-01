import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import {
  structuredPointerCallerKey,
  structuredSessionPointerCallerKey
} from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  chatStatusInTurn,
  terminalPhaseInTurn
} from '../../../../orchestration/terminal-authority/release/worker-auto-release-activity'

type InterruptibleRuntime = Pick<OrcaRuntimeService, 'sendTerminal'> &
  Partial<Pick<OrcaRuntimeService, 'resolveMailboxTerminal' | 'agentTransitions'>>

/**
 * If the recipient has a running turn, ask its surface to stop through its existing stop path
 * (chat Stop or terminal interrupt keystroke), then run `nudge` so the saved mail wakes the next turn.
 * Idle, exited or unopened recipients receive normal mail with no stop and no cold open.
 */
export function interruptRunningWorkerTurnAndNudge(
  runtime: InterruptibleRuntime,
  db: OrchestrationDb,
  to: string,
  nudge: () => void
): void {
  const custody = structuredMailboxCustody(to, db)
  if (typeof custody === 'object') {
    const host = getStructuredAgentSessionHost()
    if (
      host?.hasSession(custody.sessionId) &&
      chatStatusInTurn(host.readStatusSummary(custody.sessionId)?.status)
    ) {
      const fence = host.deps.store.getConversation(custody.sessionId)?.currentFence
      if (fence !== undefined) {
        void host
          .cancel(
            {
              callerKey: custody.dispatchId
                ? structuredPointerCallerKey(custody.dispatchId)
                : structuredSessionPointerCallerKey(custody.sessionId)
            },
            {
              envelope: {
                sessionId: custody.sessionId,
                clientOperationId: mintAgentSessionOperationId(Date.now()),
                expectedRuntimeFence: fence,
                payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                  method: 'agentSession.cancel',
                  sessionId: custody.sessionId,
                  fields: {}
                })
              }
            }
          )
          .catch(() => undefined)
      }
    }
    nudge()
    return
  }

  const terminal = runtime.resolveMailboxTerminal?.(to)
  if (!terminal) {
    nudge()
    return
  }
  const terminalInTurn =
    (terminal.lastAgentStatusObservedLive &&
      (terminal.lastAgentStatus === 'working' || terminal.lastAgentStatus === 'permission')) ||
    terminal.paneKeys.some((paneKey) =>
      terminalPhaseInTurn(runtime.agentTransitions?.phaseOf(paneKey))
    )
  if (!terminalInTurn) {
    nudge()
    return
  }
  void runtime
    .sendTerminal(terminal.handle, { interrupt: true }, { inputKind: 'orchestration' })
    .catch(() => undefined)
    .finally(nudge)
}
