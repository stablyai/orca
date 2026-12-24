// An agent asking its owner on an item: a banner and a phone push under its Needs permission switch,
// whose tap opens the item's page.
import type { Bot } from '../../shared/bot-types'
import { botItemQuestionLine } from '../../shared/bots/bot-item-ask'
import { botItemPaneKey, botItemUidOfPaneKey } from '../../shared/bots/bot-notification-pane-keys'
import { formatBotItemNumber, type BotItem } from '../../shared/bots/bot-items'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { RuntimeMobileNotificationController } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import type { BotOwnerNoticeDeps } from './bot-could-not-finish'
import type { BotItemEventRecord } from './bot-items-schema'
import { botOwnerNoticeText } from './bot-owner-notice-copy'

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
): void {
  const asked = askingMove(write)
  if (!asked) {
    return
  }
  // Even when this ask sends no notice of its own, the one before it is no longer the question.
  deps.withdrawReplacedQuestion?.(item.uid)
  if (!bot || bot.paused || !bot.notifications.needsPermission || actsForAccounts != null) {
    return
  }
  const question = item.question
  const line = question
    ? botItemQuestionLine(question.decisions?.[0]?.question ?? question.gist ?? question.text)
    : ''
  deps.notify({
    id: `bot-item-ask:${item.uid}:${asked.id}`,
    title: botOwnerNoticeText('askedYou', { bot: bot.name }),
    body: [`${formatBotItemNumber(item.number)} ${item.title}`, line].filter(Boolean).join(' · '),
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    paneKey: botItemPaneKey(item.uid),
    botId: bot.id
  })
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

/** The worker reports committed moves out of Needs you in write order, including bot deletion. */
export function retireAnsweredBotItemQuestions(
  announced: AnnouncedBotItemQuestions,
  answered: readonly string[]
): void {
  const uids = new Set(answered)
  const desktop = getRuntimeDesktopSurface()
  for (const uid of uids) {
    desktop.removeNotifications?.(botItemPaneKey(uid))
  }
  for (const delivery of localDeliveries(announced)) {
    const uid = botItemUidOfPaneKey(delivery.paneKey)
    if (uid && uids.has(uid)) {
      announced.retireDelivery(delivery)
    }
  }
}
