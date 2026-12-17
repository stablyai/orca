// Direct final-answer delivery when a Lark turn end has no live turn slot: prefer the durable
// outbox row and otherwise retry the same deterministic sends so missing continuations are resent.
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  localTurnReplyDeliveryId,
  localTurnReplyEntry
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import { deliverLarkAnswer } from './lark-answer-delivery'
import type { LarkRestClient } from './lark-rest-client'
import {
  isLarkPermanentSendFailure,
  isLarkSendPermissionError,
  type LarkSendOutcome
} from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'
import { recordLarkSentReply } from './lark-topic-history'

const DIRECT_RETRIES = 5
const DIRECT_RETRY_MAX_MS = 30_000

export async function deliverDirectLarkTurnEnd(input: {
  client: LarkRestClient
  stateStore: LarkStateStore
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  markdown: string
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  journal?: ConnectorReplyJournal | null
  drainReplies: (appId: string) => Promise<void>
  finishStream?: (appId: string, deliveryIds: readonly string[]) => Promise<void>
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  isActive?: () => boolean
}): Promise<void> {
  const { appId, markdown, event } = input
  const { externalId } = event.conversation
  await input.finishStream?.(appId, event.answerDeliveryId ? [event.answerDeliveryId] : [])
  const durable = localTurnReplyEntry(event)
  if (durable && input.journal?.enqueueFilled) {
    try {
      if (await input.journal.enqueueFilled(durable)) {
        await input.drainReplies(appId)
        return
      }
    } catch {
      // Fall through to direct delivery when the journal cannot persist the row.
    }
  }
  const target = resolveLarkDeliveryTarget(
    input.stateStore,
    input.getBotNameForApp,
    appId,
    externalId
  )
  if (!target) {
    return
  }
  const uuid = localTurnReplyDeliveryId(externalId, event.turnId, event.at, markdown)
  const attempt = async (retry: number): Promise<void> => {
    if (input.isActive && !input.isActive()) {
      return
    }
    try {
      const sentId = await deliverLarkAnswer(input.client, target, markdown, target.botName, {
        replyInThreadDisabled: input.replyInThreadDisabled,
        uuid
      })
      recordLarkSentReply(sentId, markdown)
      input.onSendOutcome?.(appId, 'sent')
    } catch (error: unknown) {
      if (isLarkSendPermissionError(error)) {
        input.onSendOutcome?.(appId, 'missing_permission')
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
        return
      }
      if (isLarkPermanentSendFailure(error) || retry >= DIRECT_RETRIES) {
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
        return
      }
      const timer = setTimeout(
        () => {
          if (!input.isActive || input.isActive()) {
            void attempt(retry + 1)
          }
        },
        Math.min(DIRECT_RETRY_MAX_MS, 1_000 * 2 ** retry)
      )
      timer.unref?.()
    }
  }
  await attempt(0)
}
