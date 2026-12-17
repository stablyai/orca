// Direct final-answer delivery when a Lark turn end has no live turn slot or outbox row.
import { localTurnReplyDeliveryId } from '../external-conversations/local-connector-replies'
import { deliverLarkAnswer, resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import type { LarkRestClient } from './lark-rest-client'
import { isLarkSendPermissionError, type LarkSendOutcome } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'
import { recordLarkSentReply } from './lark-topic-history'

export async function deliverDirectLarkTurnEnd(input: {
  client: LarkRestClient
  stateStore: LarkStateStore
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  externalId: string
  turnId: number | null
  at: number
  markdown: string
  finishStream?: (appId: string, deliveryIds: readonly string[]) => Promise<void>
  answerDeliveryId?: string
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
}): Promise<void> {
  await input.finishStream?.(input.appId, input.answerDeliveryId ? [input.answerDeliveryId] : [])
  const target = resolveLarkDeliveryTarget(
    input.stateStore,
    input.getBotNameForApp,
    input.appId,
    input.externalId
  )
  if (!target) {
    return
  }
  const uuid = localTurnReplyDeliveryId(input.externalId, input.turnId, input.at, input.markdown)
  await deliverLarkAnswer(input.client, target, input.markdown, target.botName, {
    replyInThreadDisabled: input.replyInThreadDisabled,
    uuid
  })
    .then((sentId) => {
      recordLarkSentReply(sentId, input.markdown)
      input.onSendOutcome?.(input.appId, 'sent')
    })
    .catch((err: unknown) => {
      if (isLarkSendPermissionError(err)) {
        input.onSendOutcome?.(input.appId, 'missing_permission')
      }
      console.warn('[lark-bridge] direct turn-end delivery failed', err)
    })
}
