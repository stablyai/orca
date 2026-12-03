import * as z from 'zod'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { agentMessageShownName } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import {
  SENT_SESSION_REQUEST_PRESENTATION,
  SentSessionRequestSchema,
  sentSessionRequestBody
} from '../../../../../../shared/native-chat/transcript/events/sent-session-request'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import {
  attachMutationReplayNudge,
  type MutationReplayNudge
} from '../../../orchestration/mutations/orchestration-mutation-receipt'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { messageReplayNudge } from './mutation-replay-nudge'
import { planWorkerFollowUp } from './worker-follow-up'

export const SentSessionRequestPublicationSchema = lazyZodSchema(() =>
  z.object({
    destination: z.object({
      sessionId: z.string(),
      epoch: z.string(),
      contextId: z.string().nullable()
    }),
    card: SentSessionRequestSchema,
    messageId: z.string().min(1),
    observedAt: z.number()
  })
)

export type SentSessionRequestPublication = z.infer<typeof SentSessionRequestPublicationSchema>

/** A replay can finish the journal write using the original sender's destination. */
export function sentSessionRequestReplayNudge(
  publication: SentSessionRequestPublication | undefined,
  message: Pick<MessageRow, 'to_handle' | 'type'>
): MutationReplayNudge | undefined {
  return publication
    ? {
        kind: 'messages',
        targets: [{ to: message.to_handle, type: message.type }],
        sentSessionRequest: publication
      }
    : undefined
}

export function retainSentSessionRequest(
  receipt: unknown,
  publication: SentSessionRequestPublication
): unknown {
  const nudge = messageReplayNudge(receipt)
  if (nudge?.kind !== 'messages') {
    return receipt
  }
  return attachMutationReplayNudge(receipt, {
    ...nudge,
    mailNudged: true,
    sentSessionRequest: publication
  })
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

type CapturedSentSessionRequest = {
  source: SentSessionRequestSource
  destination: SentSessionRequestPublication['destination']
}

export function captureSentSessionRequest(
  runtime: OrcaRuntimeService,
  to: string,
  caller: OrchestrationEntryCaller | undefined,
  params: { type?: string; subject: string }
): Promise<CapturedSentSessionRequest | null> | null {
  const source = sentSessionRequestSource(caller, params)
  if (!source || isGroupAddress(to)) {
    return null
  }
  const { sessionId, contextId } = source
  try {
    const address = isOrcaSessionId(to) ? formatOrcaSessionAddress(to) : to
    if (!mayReachAnotherLocalChat(runtime, address, source)) {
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
  { sessionId, purpose }: SentSessionRequestSource
): boolean {
  const db = runtime.getOrchestrationDb()
  const dispatchId = address.startsWith('dispatch:') ? address.slice('dispatch:'.length) : null
  if (dispatchId && db.getFederatedDispatch(dispatchId)) {
    return false
  }
  if (localRecipientSession(runtime, address, sessionId)) {
    return true
  }
  const followUp = dispatchId && planWorkerFollowUp(db, dispatchId, purpose)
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

export function finishSentSessionRequest(
  publication: SentSessionRequestPublication | undefined,
  durable: boolean
): ((receipt: unknown) => Promise<unknown>) | undefined {
  if (!publication) {
    return undefined
  }
  const published = publishSentSessionRequest(publication)
  return async (receipt) => {
    const result = await receipt
    return (await published) === 'retry' && durable
      ? retainSentSessionRequest(result, publication)
      : result
  }
}

export async function publishSentSessionRequest(
  publication: SentSessionRequestPublication
): Promise<'settled' | 'retry'> {
  const { destination, card, messageId, observedAt } = publication
  try {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return 'retry'
    }
    // A false result means this epoch or context is gone.
    await host.appendAgentStart(
      destination,
      {
        messageId: `${SENT_SESSION_REQUEST_PRESENTATION}:${messageId}`,
        body: sentSessionRequestBody(card)
      },
      observedAt
    )
    return 'settled'
  } catch (error) {
    logPublicationFailure(error)
    return 'retry'
  }
}

function logPublicationFailure(error: unknown): void {
  try {
    console.warn('[orchestration] recording a sent session request failed', error)
  } catch {
    // Display bookkeeping cannot change the mail receipt.
  }
}
