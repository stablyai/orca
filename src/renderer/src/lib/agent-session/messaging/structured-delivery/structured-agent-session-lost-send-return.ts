import { AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { agentSessionWriteNotDoneParts } from '../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type { SendRecordedResult } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import {
  findStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { handBack } from './structured-agent-session-send-runtime'

type LostSendCheck = { messageIds: Set<string>; ask: () => Promise<void> }

const checks = new Map<string, LostSendCheck>()

function unconfirmedSend(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionPendingSend | undefined {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  return entry?.phase === 'unconfirmed' ? entry : undefined
}

/** Whether the host never took the message and now never will; null when it gave no answer. */
async function closedAsLost(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<boolean | null> {
  const support = await structuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY
  )
  if (support !== 'supported') {
    return support === 'unknown' ? null : false
  }
  try {
    const answer = await callStructuredAgentSession<SendRecordedResult>(
      target,
      'agentSession.sendRecorded',
      { sessionId, clientMessageId, closeIfAbsent: true }
    )
    return answer.neverAdmitted === true
  } catch (error) {
    return isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
      ? null
      : false
  }
}

/** Returns an unconfirmed message its paired host never took: asked now, then at each reconnect until answered. */
export function returnStructuredAgentSessionSendIfLost(
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget
): void {
  if (target.kind !== 'environment') {
    return
  }
  const running = checks.get(sessionId)
  if (running) {
    running.messageIds.add(clientMessageId)
    void running.ask()
    return
  }
  const { environmentId } = target
  const messageIds = new Set([clientMessageId])
  let asking = false
  const ask = async (): Promise<void> => {
    if (asking) {
      return
    }
    asking = true
    try {
      // Also visits ids added meanwhile. One at a time, so several come back in the order they were sent.
      for (const id of messageIds) {
        let contact: RuntimeHostContact
        let lost: boolean | null
        do {
          contact = readRuntimeHostContact(environmentId)
          lost = unconfirmedSend(sessionId, id) ? await closedAsLost(target, sessionId, id) : false
        } while (lost === null && runtimeHostContactRegainedSince(contact, environmentId))
        if (lost === null) {
          return
        }
        const entry = unconfirmedSend(sessionId, id)
        if (entry && lost) {
          // The send runtime is gone by now. Its target still identifies the annotation receipt.
          handBack(
            entry,
            ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')],
            undefined,
            target
          )
        }
        messageIds.delete(id)
      }
    } finally {
      asking = false
    }
    stopContact()
    checks.delete(sessionId)
  }
  const stopContact = subscribeRuntimeHostContactRegained(environmentId, () => void ask())
  checks.set(sessionId, { messageIds, ask })
  void ask()
}
