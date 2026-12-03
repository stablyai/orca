import * as z from 'zod'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { agentMessageShownName } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import {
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
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import type { MutationReplayNudge } from '../../../orchestration/mutations/orchestration-mutation-receipt'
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

type SentSessionRequestDraft = {
  destination: SentSessionRequestPublication['destination']
  purpose: SentSessionRequestPublication['card']['purpose']
  subject: string
}

export function captureSentSessionRequest(
  caller: OrchestrationEntryCaller | undefined,
  params: { to?: string; type?: string; subject: string }
): Promise<SentSessionRequestDraft | null> | null {
  const session = sessionCallerOf(caller)
  const { to, type, subject } = params
  if (!session || !to || isGroupAddress(to) || (type !== 'question' && type !== 'handoff')) {
    return null
  }
  return captureSentSessionRequestDestination(session.sessionId).then((destination) =>
    destination ? { destination, purpose: type, subject } : null
  )
}

async function captureSentSessionRequestDestination(
  sessionId: string
): Promise<SentSessionRequestPublication['destination'] | null> {
  try {
    return (await getStructuredAgentSessionHost()?.captureAgentStartDestination(sessionId)) ?? null
  } catch (error) {
    logPublicationFailure(error)
    return null
  }
}

export function prepareSentSessionRequest(
  runtime: OrcaRuntimeService,
  recipientMailbox: string,
  draft: SentSessionRequestDraft
): Pick<SentSessionRequestPublication, 'destination' | 'card'> | null {
  const { destination, purpose, subject } = draft
  try {
    const target = structuredMailboxCustody(recipientMailbox, runtime.getOrchestrationDb())
    if (
      typeof target !== 'object' ||
      target.sessionId === destination.sessionId ||
      !isOrcaSessionId(target.sessionId)
    ) {
      return null
    }
    const targetAddress = formatOrcaSessionAddress(target.sessionId)
    const recipient = agentMessageShownName(runtime.orchestrationSenderNames.sender(targetAddress))
    return recipient
      ? {
          destination,
          card: {
            purpose,
            recipient: sliceAtCodeUnitLimit(recipient, 200),
            subject: sliceAtCodeUnitLimit(subject, 300)
          }
        }
      : null
  } catch (error) {
    logPublicationFailure(error)
    return null
  }
}

export async function publishSentSessionRequest(
  publication: SentSessionRequestPublication
): Promise<void> {
  const { destination, card, messageId, observedAt } = publication
  try {
    await getStructuredAgentSessionHost()?.appendAgentStart(
      destination,
      { messageId: `sent-session-request:${messageId}`, body: sentSessionRequestBody(card) },
      observedAt
    )
  } catch (error) {
    logPublicationFailure(error)
  }
}

function logPublicationFailure(error: unknown): void {
  try {
    console.warn('[orchestration] recording a sent session request failed', error)
  } catch {
    // Display bookkeeping cannot change the mail receipt.
  }
}
