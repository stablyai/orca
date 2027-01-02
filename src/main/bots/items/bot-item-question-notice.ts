// An agent asking its owner on an item: a banner and a phone push under its Needs permission switch,
// whose tap opens the item's page.
import type { Bot } from '#shared/bot-types'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import { botItemPaneKey, botItemUidOfPaneKey } from '#shared/bots/chats/bot-notification-pane-keys'
import { formatBotItemNumber, type BotItem } from '#shared/bots/items/bot-items'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import type { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { BotOwnerNoticeDeps } from '../automations/bot-could-not-finish'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord } from './bot-items-schema'
import { botOwnerNoticeText } from '../core/bot-owner-notice-copy'

export function askingMove(write: readonly BotItemEventRecord[]): BotItemEventRecord | undefined {
  return write.findLast((event) => event.kind === 'status' && event.data.to === 'needs_you')
}

/** `write`: the events of the agent's write; one that moved the item to Needs you asks. Its move is
 *  its last event, and an earlier ask in the same millisecond can share the group. */
export function notifyBotItemQuestion(
  deps: BotOwnerNoticeDeps,
  bot: Bot | undefined,
  item: BotItem,
  write: readonly BotItemEventRecord[],
  actsForAccounts: readonly string[] | null = null
): string | null {
  const asked = askingMove(write)
  if (!asked) {
    return null
  }
  // Even when this ask sends no notice of its own, the one before it is no longer the question.
  deps.withdrawReplacedQuestion?.(item.uid)
  if (!bot || bot.paused || !bot.notifications.needsPermission || actsForAccounts != null) {
    return null
  }
  const question = item.question
  const line = question
    ? botItemQuestionLine(question.decisions?.[0]?.question ?? question.gist ?? question.text)
    : ''
  const id = `bot-item-ask:${item.uid}:${asked.id}`
  return deps.notify({
    id,
    title: botOwnerNoticeText('askedYou', { bot: bot.name }),
    body: [`${formatBotItemNumber(item.number)} ${item.title}`, line].filter(Boolean).join(' · '),
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    paneKey: botItemPaneKey(item.uid),
    botId: bot.id
  }) === true
    ? id
    : null
}

export type AnnouncedBotItemQuestions = Pick<
  RuntimeMobileNotificationController,
  'liveDeliveries' | 'retireDelivery'
>

const localDeliveries = (announced: AnnouncedBotItemQuestions) =>
  announced.liveDeliveries().filter((delivery) => !delivery.executionHost)

/** Takes an item's question off the desktop and the owner's phones; `replaced` when a newer one follows. */
export function withdrawBotItemQuestion(
  announced: AnnouncedBotItemQuestions,
  uid: string,
  replaced = false
): void {
  const paneKey = botItemPaneKey(uid)
  const deliveries = localDeliveries(announced).filter((delivery) => delivery.paneKey === paneKey)
  getRuntimeDesktopSurface().removeNotifications?.(
    paneKey,
    replaced ? deliveries.map((delivery) => delivery.notificationId) : undefined
  )
  for (const delivery of deliveries) {
    announced.retireDelivery(delivery)
  }
}

/** Takes the banner and phone push of each item that no longer waits on its owner off, wherever it was
 *  answered. Reads the status itself: a change can name an item as it was before the answer. */
export async function retireAnsweredBotItemQuestions(
  announced: AnnouncedBotItemQuestions,
  store: Pick<BotItemsRemote, 'getStatus'>,
  /** Every item with a live phone delivery without it. A banner can outlive that delivery. */
  changedUids?: readonly string[]
): Promise<void> {
  const uids = new Set(
    changedUids ?? localDeliveries(announced).map(({ paneKey }) => botItemUidOfPaneKey(paneKey))
  )
  for (const uid of uids) {
    const status = uid && (await store.getStatus(uid))
    // Null: another profile's item, which may still wait there.
    if (uid && status && status !== 'needs_you') {
      withdrawBotItemQuestion(announced, uid)
    }
  }
}
