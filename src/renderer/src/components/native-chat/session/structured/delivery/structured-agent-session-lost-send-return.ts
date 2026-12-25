import { AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type { SendRecordedResult } from '../../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  findStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import { handBack } from './structured-agent-session-send-runtime'

/** The host closes a silent old socket within 60 s, so no copy left in one can arrive after the check. */
export const STRUCTURED_AGENT_SESSION_LOST_SEND_CHECK_MS = 75_000

type LostSendCheck = { messageIds: Set<string>; wait: () => void }

const checks = new Map<string, LostSendCheck>()

function unconfirmedSend(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionPendingSend | undefined {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  return entry?.phase === 'unconfirmed' ? entry : undefined
}

/** Whether the host proves it never took the message; null when it gave no answer. */
async function neverAdmitted(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<boolean | null> {
  const support = await structuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY
  )
  if (support !== 'supported') {
    return support === 'unknown' ? null : false
  }
  try {
    const answer = await callStructuredAgentSession<SendRecordedResult>(
      target,
      'agentSession.sendRecorded',
      { sessionId, clientMessageId }
    )
    return answer.neverAdmitted === true
  } catch (error) {
    return isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
      ? null
      : false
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
        const lost = inContact() ? await neverAdmitted(target, sessionId, id) : null
        if (!inContact()) {
          return
        }
        if (lost === null) {
          wait()
          return
        }
        const entry = unconfirmedSend(sessionId, id)
        if (entry && lost) {
          handBack(entry, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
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
