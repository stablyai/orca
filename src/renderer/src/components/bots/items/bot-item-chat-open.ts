import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemChatOpenTargetResult } from '../../../../../shared/rpc-contract/bots-items-params'
import { openBotSession } from '../bot-session-open'

const OPEN_TARGET_TIMEOUT_MS = 2_000

/** Asks an item's host which chats it opens; null from an older or unreachable host, and
 *  'superseded' once the user went elsewhere meanwhile. */
export async function askItemChatOpenTarget(
  bot: Bot,
  uid: string
): Promise<BotItemChatOpenTargetResult | null | 'superseded'> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const frontTab = selectFrontTab(useAppStore.getState())?.id
  const target = await callBotRpc<BotItemChatOpenTargetResult>(
    bot,
    'bots.items.chatOpenTarget',
    { item: uid },
    { timeoutMs: OPEN_TARGET_TIMEOUT_MS }
  ).catch(() => null)
  const wentElsewhere = intent.moved() || selectFrontTab(useAppStore.getState())?.id !== frontTab
  intent.stop()
  return wentElsewhere ? 'superseded' : target
}

/** Opens an item's chat, or the current Home Chat once the Home Chat it came from closed. Opens
 *  nothing when the user went elsewhere (or `signal` aborted) while its host was asked. */
export async function openBotItemChat(
  bot: Bot,
  item: Pick<BotItem, 'uid' | 'chat'>,
  sessionId: string,
  signal: AbortSignal,
  onOpened: (() => void) | null
): Promise<void> {
  const { id, kind, gone, wasHome } = item.chat
  // A replaced Home Chat reads as a plain chat, or still as Home on a page read before the change.
  const mayBeOldHome =
    (kind === 'chat' && wasHome !== false) || (kind === 'home' && id !== bot.chatSessionId)
  if (gone || !mayBeOldHome) {
    openBotSession(bot, sessionId)
    onOpened?.()
    return
  }
  const target = await askItemChatOpenTarget(bot, item.uid)
  if (signal.aborted || target === 'superseded') {
    return
  }
  // An older or unreachable host cannot say; the saved chat opens then.
  openBotSession(bot, target?.sessionId ?? sessionId)
  onOpened?.()
}
