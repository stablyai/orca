// Builds the in-place status-card updater for a claimed Lark reply slot.
import type { LarkCard2 } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { updateOrRecallStatusCard } from './lark-status-card-patch'
import type { ClaimedLarkStatusCard } from './lark-status-cards'

export function buildLarkStatusCardUpdater(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  answerDeliveryId: string,
  claimed: ClaimedLarkStatusCard | undefined
): ((card: LarkCard2) => Promise<boolean>) | undefined {
  if (!claimed) {
    return undefined
  }
  return claimed.alreadyPatched
    ? async () => {
        await stateStore.flush({ throwOnError: true })
        return true
      }
    : (card: LarkCard2) =>
        updateOrRecallStatusCard(client, stateStore, appId, claimed.messageId, card, {
          answerDeliveryId,
          releaseClaim: claimed.release
        })
}
