import * as z from 'zod'
import {
  SENT_SESSION_REQUEST_PRESENTATION,
  SentSessionRequestSchema,
  sentSessionRequestBody
} from '../../../../../../shared/native-chat/transcript/events/sent-session-request'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import type { ChatSentRequestRecordedResult } from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { track } from '../../../../../telemetry/client'
import { attachMutationReplayNudge } from '../../../orchestration/mutations/orchestration-mutation-receipt'
import { messageReplayNudge } from './mutation-replay-nudge'
import type { SentSessionRequestPublication } from './sent-session-request-journal'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  noteSentSessionRequestMailNudged,
  readSentSessionRequestPublication,
  recordSentSessionRequestPublication,
  retireSentSessionRequestPublication,
  type SentSessionRequestReceiptKey
} from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'

const SentSessionRequestPublicationSchema = lazyZodSchema(() =>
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

type SentSessionRequestRecovery = {
  messageId: string
  notify: (nudge: () => void) => void
  finish: (receipt: unknown) => Promise<unknown>
}

export function trackChatSentRequestRecorded(
  kind: SentSessionRequestPublication['card']['purpose'],
  result: ChatSentRequestRecordedResult
): void {
  try {
    track('chat_sent_request_recorded', { kind, result })
  } catch {
    // Telemetry never affects sending mail.
  }
}

export function stageSentSessionRequest(
  db: OrchestrationDb,
  key: SentSessionRequestReceiptKey | undefined,
  publication: SentSessionRequestPublication | undefined
): SentSessionRequestRecovery | undefined {
  if (!publication) {
    return undefined
  }
  if (key) {
    try {
      const stored = { publication: JSON.stringify(publication), mailNudged: false }
      recordSentSessionRequestPublication(db, key, stored.publication)
      return sentSessionRequestRecovery(db, key, publication, stored, true)
    } catch (error) {
      logPublicationFailure(error)
    }
  }
  let reported = false
  return {
    messageId: publication.messageId,
    notify: (nudge) => nudge(),
    finish: async (receipt) => {
      const outcome = await publishSentSessionRequest(publication)
      if (!reported) {
        reported = true
        trackChatSentRequestRecorded(publication.card.purpose, outcome)
      }
      return receipt
    }
  }
}

export function resumeSentSessionRequest(
  db: OrchestrationDb,
  key: SentSessionRequestReceiptKey | undefined
): SentSessionRequestRecovery | undefined {
  if (!key) {
    return undefined
  }
  try {
    const saved = readSentSessionRequestPublication(db, key)
    if (saved) {
      const publication = SentSessionRequestPublicationSchema.parse(JSON.parse(saved.publication))
      return sentSessionRequestRecovery(db, key, publication, saved, false)
    }
  } catch (error) {
    logPublicationFailure(error)
  }
  return undefined
}

function sentSessionRequestRecovery(
  db: OrchestrationDb,
  key: SentSessionRequestReceiptKey,
  publication: SentSessionRequestPublication,
  stored: { publication: string; mailNudged: boolean },
  reportTelemetry: boolean
): SentSessionRequestRecovery {
  let notified = stored.mailNudged
  let retryPending = false
  let reported = false
  const noteNotification = () => {
    try {
      noteSentSessionRequestMailNudged(db, key, stored.publication)
    } catch (error) {
      logPublicationFailure(error)
    }
  }
  return {
    messageId: publication.messageId,
    notify: (nudge) => {
      if (notified) {
        return
      }
      nudge()
      notified = true
      if (retryPending) {
        noteNotification()
      }
    },
    finish: async (receipt) => {
      const result = await receipt
      try {
        const outcome = await publishSentSessionRequest(publication)
        if (reportTelemetry && !reported) {
          reported = true
          trackChatSentRequestRecorded(publication.card.purpose, outcome)
        }
        if (outcome === 'written' || outcome === 'chat_cleared') {
          retireSentSessionRequestPublication(db, key, stored.publication)
          return result
        }
      } catch (error) {
        logPublicationFailure(error)
      }
      retryPending = true
      if (notified && !stored.mailNudged) {
        noteNotification()
      }
      const nudge = messageReplayNudge(result)
      return nudge ? attachMutationReplayNudge(result, nudge) : result
    }
  }
}

async function publishSentSessionRequest(
  publication: SentSessionRequestPublication
): Promise<'written' | 'chat_cleared' | 'chat_host_not_ready' | 'write_failed'> {
  const { destination, card, messageId, observedAt } = publication
  try {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return 'chat_host_not_ready'
    }
    // A false result means this epoch or context is gone.
    const written = await host.appendAgentStart(
      destination,
      {
        messageId: `${SENT_SESSION_REQUEST_PRESENTATION}:${messageId}`,
        body: sentSessionRequestBody(card)
      },
      observedAt
    )
    return written ? 'written' : 'chat_cleared'
  } catch (error) {
    logPublicationFailure(error)
    return 'write_failed'
  }
}

export function logPublicationFailure(error: unknown): void {
  try {
    console.warn('[orchestration] recording a sent session request failed', error)
  } catch {
    // Display bookkeeping cannot change the mail receipt.
  }
}
