import { AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  findStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import { handBack } from './structured-agent-session-send-runtime'

/** So long that a copy left in a frozen link's old socket cannot reach the host after the check. */
export const STRUCTURED_AGENT_SESSION_LOST_SEND_CHECK_MS = 30_000

type LostSendCheck = { messageIds: Set<string>; wait: () => void }

const checks = new Map<string, LostSendCheck>()

function unconfirmedSend(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionPendingSend | undefined {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  return entry?.phase === 'unconfirmed' ? entry : undefined
}

/** Null when the host gave no answer, which proves nothing. */
async function sendRecorded(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<boolean | null> {
  try {
    if (
      !(await structuredAgentSessionHostSupports(
        target,
        AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY
      ))
    ) {
      return null
    }
    const answer = await callStructuredAgentSession<{ recorded: boolean }>(
      target,
      'agentSession.sendRecorded',
      { sessionId, clientMessageId }
    )
    return answer.recorded
  } catch {
    return null
  }
}

/** Returns an unconfirmed message once its paired host, in steady contact, says it never got it. */
export function returnStructuredAgentSessionSendIfLost(
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget
): void {
  if (target.kind !== 'environment' || answersAsTeammateDevice(target)) {
    return
  }
  const running = checks.get(sessionId)
  if (running) {
    running.messageIds.add(clientMessageId)
    running.wait()
    return
  }
  const { environmentId } = target
  const messageIds = new Set([clientMessageId])
  let timer: ReturnType<typeof setTimeout> | undefined
  const wait = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void check(), STRUCTURED_AGENT_SESSION_LOST_SEND_CHECK_MS)
  }
  const stopContact = subscribeRuntimeHostContactRegained(environmentId, wait)
  const check = async (): Promise<void> => {
    const contact = readRuntimeHostContact(environmentId)
    const inContact = (): boolean =>
      Boolean(readRuntimeHostStatusEntry(environmentId)?.status) &&
      !runtimeHostContactRegainedSince(contact, environmentId)
    // One at a time, so several come back in the order they were sent.
    for (const id of Array.from(messageIds)) {
      if (unconfirmedSend(sessionId, id)) {
        const recorded = inContact() ? await sendRecorded(target, sessionId, id) : null
        if (recorded === null || !inContact()) {
          return
        }
        const lost = unconfirmedSend(sessionId, id)
        if (lost && !recorded) {
          handBack(lost, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
        }
      }
      messageIds.delete(id)
    }
    if (messageIds.size === 0) {
      stopContact()
      checks.delete(sessionId)
    }
  }
  checks.set(sessionId, { messageIds, wait })
  wait()
}
