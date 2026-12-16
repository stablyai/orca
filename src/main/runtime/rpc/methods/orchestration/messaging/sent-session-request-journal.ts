import {
  formatOrcaSessionAddress,
  isOrcaSessionId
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
import { logPublicationFailure } from './sent-session-request-recovery'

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

function sentSessionRequestSource(
  caller: OrchestrationEntryCaller | undefined,
  { type, subject }: { type?: string; subject: string }
): SentSessionRequestSource | null {
  const session = sessionCallerOf(caller)
  if (!session || (type !== 'question' && type !== 'handoff')) {
    return null
  }
  try {
    const { sessionId } = session
    const record = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    return record
      ? {
          sessionId,
          contextId: record.providerContextBoundary?.operationId ?? null,
          purpose: type,
          subject
        }
      : null
  } catch (error) {
    logPublicationFailure(error)
    return null
  }
}

export type CapturedSentSessionRequest = {
  source: SentSessionRequestSource
  destination: SentSessionRequestPublication['destination']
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
    // The reachability check already planned this worker. Reuse that for the send's first look only:
    // `--item` looks again after its lookup, and the worker may have settled.
    planFollowUp: (id: string) => {
      if (!capture && preliminary?.id === id) {
        const result = preliminary.result
        preliminary = undefined
        return result
      }
      return plan(id)
    }
  }
}

function captureSentSessionRequest(
  runtime: OrcaRuntimeService,
  to: string,
  caller: OrchestrationEntryCaller | undefined,
  params: { type?: string; subject: string },
  planFollowUp: (dispatchId: string) => ReturnType<typeof planWorkerFollowUp>
): Promise<CapturedSentSessionRequest | null> | null {
  const source = sentSessionRequestSource(caller, params)
  if (!source || isGroupAddress(to)) {
    return null
  }
  const { sessionId, contextId } = source
  try {
    const address = isOrcaSessionId(to) ? formatOrcaSessionAddress(to) : to
    if (!mayReachAnotherLocalChat(runtime, address, sessionId, planFollowUp)) {
      return null
    }
    const host = getStructuredAgentSessionHost()
    const captured = host?.captureAgentStartDestination(sessionId)
    return captured
      ? captured
          .catch(() => {
            const record = host?.deps.store.getConversation(sessionId)
            return record && (record.providerContextBoundary?.operationId ?? null) === contextId
              ? host?.captureAgentStartDestination(sessionId)
              : null
          })
          .then((destination) =>
            destination?.contextId === contextId ? { destination, source } : null
          )
          .catch((error: unknown) => {
            logPublicationFailure(error)
            return null
          })
      : null
  } catch (error) {
    logPublicationFailure(error)
    return null
  }
}

function mayReachAnotherLocalChat(
  runtime: OrcaRuntimeService,
  address: string,
  sessionId: string,
  planFollowUp: (dispatchId: string) => ReturnType<typeof planWorkerFollowUp>
): boolean {
  const db = runtime.getOrchestrationDb()
  const dispatchId = address.startsWith('dispatch:') ? address.slice('dispatch:'.length) : null
  if (dispatchId && db.getFederatedDispatch(dispatchId)) {
    return false
  }
  if (localRecipientSession(runtime, address, sessionId)) {
    return true
  }
  const followUp = dispatchId && planFollowUp(dispatchId)
  if (!followUp) {
    return false
  }
  if (followUp.kind === 'steer') {
    return Boolean(localRecipientSession(runtime, `dispatch:${followUp.dispatchId}`, sessionId))
  }
  const handle = followUp.resource?.terminal_handle
  return Boolean(handle && (isStructuredWorkerHandle(handle) || chatAssigneeSessionId(handle)))
}

function localRecipientSession(runtime: OrcaRuntimeService, mailbox: string, sender: string) {
  const target = structuredMailboxCustody(mailbox, runtime.getOrchestrationDb())
  return typeof target === 'object' &&
    target.sessionId !== sender &&
    isOrcaSessionId(target.sessionId)
    ? target.sessionId
    : null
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
  const { destination, source } = captured
  try {
    const target = localRecipientSession(runtime, mailbox, source.sessionId)
    const recipient =
      target &&
      agentMessageShownName(
        runtime.orchestrationSenderNames.sender(formatOrcaSessionAddress(target))
      )
    return recipient
      ? {
          destination,
          messageId: message.id,
          observedAt: Date.parse(message.created_at),
          card: {
            purpose: source.purpose,
            recipient: sliceAtCodeUnitLimit(recipient, 200),
            subject: sliceAtCodeUnitLimit(source.subject, 300)
          }
        }
      : undefined
  } catch (error) {
    logPublicationFailure(error)
    return undefined
  }
}
