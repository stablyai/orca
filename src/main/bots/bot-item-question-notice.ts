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
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord } from './bot-items-schema'
import { botOwnerNoticeText } from './bot-owner-notice-copy'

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
  if (
    !bot ||
    bot.paused ||
    !bot.notifications.needsPermission ||
    !asked ||
    actsForAccounts != null
  ) {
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
  'liveDeliveries' | 'dismiss'
>

/** Takes the banner and phone push of each item that no longer waits on its owner off, wherever it was
 *  answered. Reads the status itself: a change can name an item as it was before the answer. */
export async function retireAnsweredBotItemQuestions(
  announced: AnnouncedBotItemQuestions,
  store: Pick<BotItemsRemote, 'getStatus'>,
  /** Only these items; every announced one without it. */
  changedUids?: ReadonlySet<string>
): Promise<void> {
  for (const { notificationId, paneKey, executionHost } of announced.liveDeliveries()) {
    const uid = botItemUidOfPaneKey(paneKey)
    if (!paneKey || !uid || executionHost || (changedUids && !changedUids.has(uid))) {
      continue
    }
    const status = await store.getStatus(uid)
    // Null: another profile's item, which may still wait there.
    if (status && status !== 'needs_you') {
      getRuntimeDesktopSurface().removeNotifications?.(paneKey)
      announced.dismiss(notificationId)
    }
  }
}
