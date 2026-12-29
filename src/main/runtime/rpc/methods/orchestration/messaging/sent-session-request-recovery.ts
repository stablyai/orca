import * as z from 'zod'
import {
  SENT_SESSION_REQUEST_PRESENTATION,
  SentSessionRequestSchema,
  sentSessionRequestBody
} from '../../../../../../shared/native-chat/transcript/events/sent-session-request'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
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

/** Records the sent request in the sender's chat, then hands back the receipt. */
export type FinishPublication = <T>(receipt: T | Promise<T>) => Promise<T>

type SentSessionRequestRecovery = {
  messageId: string
  notify: (nudge: () => void) => void
  finish: FinishPublication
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
      return sentSessionRequestRecovery(db, key, publication, stored)
    } catch (error) {
      logPublicationFailure(error)
    }
  }
  return {
    messageId: publication.messageId,
    notify: (nudge) => nudge(),
    finish: async (receipt) => {
      await publishSentSessionRequest(publication)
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
      return sentSessionRequestRecovery(db, key, publication, saved)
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
  stored: { publication: string; mailNudged: boolean }
): SentSessionRequestRecovery {
  let notified = stored.mailNudged
  let retryPending = false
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
        if ((await publishSentSessionRequest(publication)) === 'settled') {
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

export function logPublicationFailure(error: unknown): void {
  try {
    console.warn('[orchestration] recording a sent session request failed', error)
  } catch {
    // Display bookkeeping cannot change the mail receipt.
  }
}
