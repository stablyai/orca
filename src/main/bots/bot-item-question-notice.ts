// An agent asking its owner on an item: a banner and a phone push under its Needs permission switch,
// whose tap opens the item's page.
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { botItemQuestionLine, botItemQuestionShape } from '../../shared/bots/bot-item-ask'
import { botItemPaneKey } from '../../shared/bots/bot-notification-pane-keys'
import { formatBotItemNumber, parseBotItemEventId, type BotItem } from '../../shared/bots/bot-items'
import type { DeliveredNotificationIdentity } from '../../shared/notifications/mobile-notification-identity'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { BotOwnerNoticeDeps } from './bot-could-not-finish'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord } from './bot-items-schema'
import { botOwnerNoticeText } from './bot-owner-notice-copy'

export const BOT_ITEM_QUESTION_NOTIFICATION_PREFIX = 'bot-item-ask:'

export function botItemQuestionNotificationId(itemUid: string, askedEventId: number): string {
  return `${BOT_ITEM_QUESTION_NOTIFICATION_PREFIX}${itemUid}:${askedEventId}`
}

export function parseBotItemQuestionNotificationId(
  notificationId: string
): { itemUid: string; askedEventId: number } | null {
  if (!notificationId.startsWith(BOT_ITEM_QUESTION_NOTIFICATION_PREFIX)) {
    return null
  }
  const body = notificationId.slice(BOT_ITEM_QUESTION_NOTIFICATION_PREFIX.length)
  const sep = body.lastIndexOf(':')
  if (sep <= 0 || sep === body.length - 1) {
    return null
  }
  const rawEventId = body.slice(sep + 1)
  if (!/^\d+$/.test(rawEventId)) {
    return null
  }
  const askedEventId = Number(rawEventId)
  if (!Number.isSafeInteger(askedEventId) || askedEventId <= 0) {
    return null
  }
  return { itemUid: body.slice(0, sep), askedEventId }
}

export type BotItemQuestionNotificationsController = {
  liveDeliveriesWithPrefix(prefix: string): readonly DeliveredNotificationIdentity[]
  retireLiveDelivery(delivery: DeliveredNotificationIdentity): void
  onDismissalStoreRecovered?(listener: () => void): () => void
}

async function hasRetiringEventAfter(
  store: BotItemsRemote,
  itemUid: string,
  afterEventId: number
): Promise<boolean> {
  let cursor = afterEventId
  for (;;) {
    const page = await store.events(itemUid, cursor, 50)
    if (page.some((event) => event.kind === 'status' || event.kind === 'snoozed')) {
      return true
    }
    if (page.length < 50) {
      return false
    }
    const next = page.at(-1)!.id
    if (next <= cursor) {
      return false
    }
    cursor = next
  }
}

export function createBotItemQuestionNotificationReconciler(deps: {
  openedStore: () => BotItemsRemote | null
  existingStore: () => Promise<BotItemsRemote | null>
  warn: (error: unknown) => void
}) {
  let controller: BotItemQuestionNotificationsController | null = null
  let stopRecovery: (() => void) | null = null
  let disposed = false

  const dismissPrior = (itemUid: string, beforeEventId: number): void => {
    if (!controller || disposed) {
      return
    }
    for (const delivery of controller.liveDeliveriesWithPrefix(
      BOT_ITEM_QUESTION_NOTIFICATION_PREFIX
    )) {
      const parsed = parseBotItemQuestionNotificationId(delivery.notificationId)
      if (parsed && parsed.itemUid === itemUid && parsed.askedEventId < beforeEventId) {
        controller.retireLiveDelivery(delivery)
      }
    }
  }

  const reconcile = async (uids?: readonly string[]): Promise<void> => {
    const activeController = controller
    if (!activeController || disposed) {
      return
    }
    const uidFilter = uids === undefined ? null : new Set(uids)
    const candidates: {
      delivery: DeliveredNotificationIdentity
      itemUid: string
      askedEventId: number
    }[] = []
    for (const delivery of activeController.liveDeliveriesWithPrefix(
      BOT_ITEM_QUESTION_NOTIFICATION_PREFIX
    )) {
      const parsed = parseBotItemQuestionNotificationId(delivery.notificationId)
      if (parsed && (!uidFilter || uidFilter.has(parsed.itemUid))) {
        candidates.push({ delivery, itemUid: parsed.itemUid, askedEventId: parsed.askedEventId })
      }
    }
    if (candidates.length === 0) {
      return
    }
    const store = uids !== undefined ? deps.openedStore() : await deps.existingStore()
    if (!store || disposed || controller !== activeController) {
      return
    }
    const candidateUids = [...new Set(candidates.map((candidate) => candidate.itemUid))]
    const { items, questions, waitingAsks } = await store.viewRows(
      candidateUids,
      true,
      undefined,
      false
    )
    if (disposed || controller !== activeController) {
      return
    }
    if (uids !== undefined && deps.openedStore() !== store) {
      return
    }
    const byUid = new Map(items.map((item) => [item.uid, item]))
    const newestAskedByUid = new Map<string, number>()
    for (const candidate of candidates) {
      newestAskedByUid.set(
        candidate.itemUid,
        Math.max(newestAskedByUid.get(candidate.itemUid) ?? 0, candidate.askedEventId)
      )
    }
    const now = Date.now()
    for (const { delivery, itemUid, askedEventId } of candidates) {
      const item = byUid.get(itemUid)
      if (!item) {
        continue
      }
      const superseded = askedEventId < (newestAskedByUid.get(itemUid) ?? 0)
      const settled = item.status !== 'needs_you' && askedEventId <= item.lastEventId
      const snoozed =
        item.status === 'needs_you' &&
        item.snoozedUntil !== null &&
        item.snoozedUntil > now &&
        askedEventId <= item.lastEventId
      const questionRecord = questions[itemUid]
      const waitingAskId = waitingAsks[itemUid] ? parseBotItemEventId(waitingAsks[itemUid]) : null
      const structuredAskAnswered =
        item.status === 'needs_you' &&
        askedEventId <= item.lastEventId &&
        questionRecord !== undefined &&
        questionRecord.actor.kind !== 'owner' &&
        botItemQuestionShape(questionRecord.data).decisions.length > 0 &&
        waitingAskId === null
      let retiredInStore = false
      if (
        !(superseded || settled || snoozed || structuredAskAnswered) &&
        item.status === 'needs_you' &&
        item.lastEventId > askedEventId
      ) {
        retiredInStore = await hasRetiringEventAfter(store, itemUid, askedEventId)
        if (disposed || controller !== activeController) {
          return
        }
        if (uids !== undefined && deps.openedStore() !== store) {
          return
        }
      }
      if (superseded || settled || snoozed || structuredAskAnswered || retiredInStore) {
        activeController.retireLiveDelivery(delivery)
      }
    }
  }

  return {
    attach: (next: BotItemQuestionNotificationsController | null): void => {
      stopRecovery?.()
      stopRecovery = null
      controller = next
      if (next && !disposed) {
        stopRecovery =
          next.onDismissalStoreRecovered?.(() => void reconcile().catch(deps.warn)) ?? null
      }
    },
    dismissPrior,
    onScopeChanged: (scope: BotChangeScope): void => {
      const uids = scope.itemUids ? Object.values(scope.itemUids).flat() : []
      if (uids.length > 0) {
        void reconcile(uids).catch(deps.warn)
      }
    },
    reconcile,
    dispose: (): void => {
      disposed = true
      stopRecovery?.()
      stopRecovery = null
      controller = null
    }
  }
}

/** `write`: the events of the agent's write; one that moved the item to Needs you asks. Its move is
 *  its last event, and an earlier ask in the same millisecond can share the group. */
export function notifyBotItemQuestion(
  deps: BotOwnerNoticeDeps,
  bot: Bot | undefined,
  item: BotItem,
  write: readonly BotItemEventRecord[],
  actsForAccounts: readonly string[] | null = null
): void {
  const asked = write.findLast((event) => event.kind === 'status' && event.data.to === 'needs_you')
  if (!asked) {
    return
  }
  deps.dismissPriorQuestions?.(item.uid, asked.id)
  if (!bot || bot.paused || !bot.notifications.needsPermission || actsForAccounts != null) {
    return
  }
  const question = item.question
  const line = question
    ? botItemQuestionLine(question.decisions?.[0]?.question ?? question.gist ?? question.text)
    : ''
  deps.notify({
    id: botItemQuestionNotificationId(item.uid, asked.id),
    title: botOwnerNoticeText('askedYou', { bot: bot.name }),
    body: [`${formatBotItemNumber(item.number)} ${item.title}`, line].filter(Boolean).join(' · '),
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    paneKey: botItemPaneKey(item.uid),
    botId: bot.id
  })
  deps.reconcileItemQuestions?.(item.uid)
}
