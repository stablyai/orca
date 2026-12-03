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
  return attachMutationReplayNudge(receipt, {
    kind: 'messages',
    targets: [],
    sentSessionRequest: publication
  })
}

type SentSessionRequestSource = {
  sessionId: string
  contextId: string | null
  purpose: SentSessionRequestPublication['card']['purpose']
  subject: string
}

export function sentSessionRequestSource(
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

export function prepareSentSessionRequest(
  runtime: OrcaRuntimeService,
  recipientMailbox: string,
  source: SentSessionRequestSource | null
): Promise<Pick<SentSessionRequestPublication, 'destination' | 'card'> | null> | null {
  if (!source) {
    return null
  }
  const { sessionId, contextId, purpose, subject } = source
  try {
    const target = structuredMailboxCustody(recipientMailbox, runtime.getOrchestrationDb())
    if (
      typeof target !== 'object' ||
      target.sessionId === sessionId ||
      !isOrcaSessionId(target.sessionId)
    ) {
      return null
    }
    const targetAddress = formatOrcaSessionAddress(target.sessionId)
    const recipient = agentMessageShownName(runtime.orchestrationSenderNames.sender(targetAddress))
    if (!recipient) {
      return null
    }
    const captured = getStructuredAgentSessionHost()?.captureAgentStartDestination(sessionId)
    return captured
      ? captured
          .then((destination) =>
            destination?.contextId === contextId
              ? {
                  destination,
                  card: {
                    purpose,
                    recipient: sliceAtCodeUnitLimit(recipient, 200),
                    subject: sliceAtCodeUnitLimit(subject, 300)
                  }
                }
              : null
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
