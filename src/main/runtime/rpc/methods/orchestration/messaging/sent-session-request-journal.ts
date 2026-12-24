import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { agentMessageShownName } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import type { SentSessionRequest } from '../../../../../../shared/native-chat/transcript/events/sent-session-request'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { planWorkerFollowUp } from './worker-follow-up'
import type { AgentStartDestination } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-start-journal'
import type { ChatSentRequestRecordedResult } from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import {
  logPublicationFailure,
  trackChatSentRequestRecorded
} from './sent-session-request-recovery'

export type SentSessionRequestPublication = {
  destination: AgentStartDestination
  card: SentSessionRequest
  messageId: string
  observedAt: number
}

type SentSessionRequestSource = {
  sessionId: string
  contextId: string | null
  purpose: SentSessionRequestPublication['card']['purpose']
  subject: string
}

type SentSessionRequestCaptureFailureResult = Exclude<
  ChatSentRequestRecordedResult,
  'written' | 'write_failed'
>

export type CapturedSentSessionRequest =
  | {
      kind: 'captured'
      source: SentSessionRequestSource
      destination: SentSessionRequestPublication['destination']
    }
  | {
      kind: 'failed'
      purpose: SentSessionRequestPublication['card']['purpose']
      sessionId: string
      result: SentSessionRequestCaptureFailureResult
    }

export function sentSessionRequestRouting(
  runtime: OrcaRuntimeService,
  to: string,
  caller: OrchestrationEntryCaller | undefined,
  params: { type?: MessageRow['type']; subject: string; interrupt?: boolean }
) {
  const plan = (id: string) => planWorkerFollowUp(runtime.getOrchestrationDb(), id, params)
  let preliminary: { id: string; result: ReturnType<typeof plan> } | undefined
  const capture = captureSentSessionRequest(runtime, to, caller, params, (id) => {
    const result = plan(id)
    preliminary = { id, result }
    return result
  })
  return {
    capture,
    planFollowUp: (id: string) =>
      !(capture instanceof Promise) && preliminary?.id === id ? preliminary.result : plan(id)
  }
}

function captureSentSessionRequest(
  runtime: OrcaRuntimeService,
  to: string,
  caller: OrchestrationEntryCaller | undefined,
  params: { type?: string; subject: string },
  planFollowUp: (dispatchId: string) => ReturnType<typeof planWorkerFollowUp>
): CapturedSentSessionRequest | Promise<CapturedSentSessionRequest> | null {
  const session = sessionCallerOf(caller)
  const purpose = params.type
  if (!session || (purpose !== 'question' && purpose !== 'handoff') || isGroupAddress(to)) {
    return null
  }
  const { sessionId } = session
  const fail = (result: SentSessionRequestCaptureFailureResult): CapturedSentSessionRequest => ({
    kind: 'failed',
    purpose,
    sessionId,
    result
  })
  let failureStage: 'recipient_unreadable' | 'chat_read_failed' = 'recipient_unreadable'
  try {
    const address = isOrcaSessionId(to) ? formatOrcaSessionAddress(to) : to
    const reach = mayReachAnotherLocalChat(runtime, address, sessionId, planFollowUp)
    if (reach === 'no') {
      return null
    }
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return fail('chat_host_not_ready')
    }
    if (reach === 'unverifiable') {
      return fail('recipient_unreadable')
    }
    failureStage = 'chat_read_failed'
    const record = host.deps.store.getConversation(sessionId)
    if (!record) {
      return fail('chat_not_found')
    }
    const contextId = record.providerContextBoundary?.operationId ?? null
    const source: SentSessionRequestSource = {
      sessionId,
      contextId,
      purpose,
      subject: params.subject
    }
    const captured = host.captureAgentStartDestination(sessionId)
    if (!captured) {
      return fail('chat_not_found')
    }
    let cleared = false
    return captured
      .catch(() => {
        const current = host.deps.store.getConversation(sessionId)
        if (!current) {
          return null
        }
        if ((current.providerContextBoundary?.operationId ?? null) !== contextId) {
          cleared = true
          return null
        }
        return host.captureAgentStartDestination(sessionId)
      })
      .then((destination): CapturedSentSessionRequest => {
        if (cleared) {
          return fail('chat_cleared')
        }
        if (!destination) {
          const current = host.deps.store.getConversation(sessionId)
          return fail(
            current && (current.providerContextBoundary?.operationId ?? null) !== contextId
              ? 'chat_cleared'
              : 'chat_not_found'
          )
        }
        return destination.contextId === contextId
          ? { kind: 'captured', destination, source }
          : fail('chat_cleared')
      })
      .catch((error: unknown): CapturedSentSessionRequest => {
        logPublicationFailure(error)
        return fail('chat_read_failed')
      })
  } catch (error) {
    logPublicationFailure(error)
    return fail(failureStage)
  }
}

function mayReachAnotherLocalChat(
  runtime: OrcaRuntimeService,
  address: string,
  sessionId: string,
  planFollowUp: (dispatchId: string) => ReturnType<typeof planWorkerFollowUp>
): 'yes' | 'no' | 'unverifiable' {
  const db = runtime.getOrchestrationDb()
  const dispatchId = address.startsWith('dispatch:') ? address.slice('dispatch:'.length) : null
  if (dispatchId && db.getFederatedDispatch(dispatchId)) {
    return 'no'
  }
  const direct = localRecipientSession(runtime, address, sessionId)
  if (direct.kind === 'local_chat') {
    return 'yes'
  }
  const followUp = dispatchId && planFollowUp(dispatchId)
  if (!followUp) {
    return direct.kind === 'unverifiable' ? 'unverifiable' : 'no'
  }
  if (followUp.kind === 'steer') {
    const steered = localRecipientSession(runtime, `dispatch:${followUp.dispatchId}`, sessionId)
    return steered.kind === 'local_chat'
      ? 'yes'
      : steered.kind === 'unverifiable'
        ? 'unverifiable'
        : 'no'
  }
  const handle = followUp.resource?.terminal_handle
  if (handle && (isStructuredWorkerHandle(handle) || chatAssigneeSessionId(handle))) {
    return 'yes'
  }
  return direct.kind === 'unverifiable' ? 'unverifiable' : 'no'
}

type LocalRecipientResolution =
  | { kind: 'local_chat'; sessionId: OrcaSessionId }
  | { kind: 'unverifiable' }
  | { kind: 'not_local_chat' }

function localRecipientSession(
  runtime: OrcaRuntimeService,
  mailbox: string,
  sender: string
): LocalRecipientResolution {
  const target = structuredMailboxCustody(mailbox, runtime.getOrchestrationDb())
  if (target === 'unverifiable') {
    return { kind: 'unverifiable' }
  }
  return typeof target === 'object' &&
    target.sessionId !== sender &&
    isOrcaSessionId(target.sessionId)
    ? { kind: 'local_chat', sessionId: target.sessionId }
    : { kind: 'not_local_chat' }
}

export function prepareSentSessionRequest(
  runtime: OrcaRuntimeService,
  mailbox: string,
  captured: CapturedSentSessionRequest | null,
  message: Pick<MessageRow, 'id' | 'created_at'>
): SentSessionRequestPublication | undefined {
  if (!captured) {
    return undefined
  }
  const purpose = captured.kind === 'captured' ? captured.source.purpose : captured.purpose
  const senderSessionId =
    captured.kind === 'captured' ? captured.source.sessionId : captured.sessionId
  try {
    const target = localRecipientSession(runtime, mailbox, senderSessionId)
    if (target.kind === 'not_local_chat') {
      return undefined
    }
    if (captured.kind === 'failed') {
      trackChatSentRequestRecorded(purpose, captured.result)
      return undefined
    }
    if (target.kind === 'unverifiable') {
      trackChatSentRequestRecorded(
        purpose,
        getStructuredAgentSessionHost() ? 'recipient_unreadable' : 'chat_host_not_ready'
      )
      return undefined
    }
    const { destination, source } = captured
    const recipient = agentMessageShownName(
      runtime.orchestrationSenderNames.sender(formatOrcaSessionAddress(target.sessionId))
    )
    if (!recipient) {
      trackChatSentRequestRecorded(purpose, 'recipient_unreadable')
      return undefined
    }
    return {
      destination,
      messageId: message.id,
      observedAt: Date.parse(message.created_at),
      card: {
        purpose: source.purpose,
        recipient: sliceAtCodeUnitLimit(recipient, 200),
        subject: sliceAtCodeUnitLimit(source.subject, 300)
      }
    }
  } catch (error) {
    logPublicationFailure(error)
    trackChatSentRequestRecorded(purpose, 'recipient_unreadable')
    return undefined
  }
}
