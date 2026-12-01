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
import { chatStatusInTurn } from '../../../../orchestration/terminal-authority/release/worker-auto-release-activity'

type InterruptibleRuntime = Partial<Pick<OrcaRuntimeService, 'interruptDirectLiveWorkerTerminal'>>

const inFlightChatStops = new Set<string>()

/**
 * If the recipient Dispatch has a running turn, ask its surface to stop through its existing stop
 * path (chat Stop or the terminal agent's safe Stop key), then run `nudge` immediately so the saved
 * mail wakes the next turn. Idle, exited or unopened recipients receive normal mail with no stop
 * and no cold open.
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
      const turnId = host.publishedWork(custody.sessionId)?.activeTurnId ?? undefined
      const key = `${custody.sessionId}:${turnId ?? 'active'}`
      if (fence !== undefined && !inFlightChatStops.has(key)) {
        inFlightChatStops.add(key)
        const fields = turnId !== undefined ? { turnId } : {}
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
                  fields
                })
              },
              ...(turnId !== undefined ? { turnId } : {})
            }
          )
          .catch(() => undefined)
          .finally(() => {
            inFlightChatStops.delete(key)
          })
      }
    }
    nudge()
    return
  }

  if (to.startsWith('dispatch:')) {
    const dispatchId = to.slice('dispatch:'.length)
    const handle =
      db.getWorkerTerminalResourceByOwner(dispatchId)?.terminal_handle ??
      db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
      db.getDispatchContextById(dispatchId)?.assignee_handle
    if (handle) {
      runtime.interruptDirectLiveWorkerTerminal?.(handle, to)
    }
  }
  nudge()
}
