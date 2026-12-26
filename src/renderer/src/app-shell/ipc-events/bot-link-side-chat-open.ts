import { toast } from 'sonner'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { openBotChatTab } from '@/components/bots/chats/bot-session-open'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent, type ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { callBotRpc } from '@/lib/bot-hosts'
import { logBotDeepLinkOutcome, sayNotOpened } from '@/lib/bot-link-open-feedback'
import { resolveBotLinkCachedOrRefresh } from './bot-link-open'

// Snapshot cancellation before openBotChatTab stops the watcher, so cleanup is not mislogged as cancellation.
function trackTabOpenIntent(intent: ChatOpenIntent): {
  tabIntent: ChatOpenIntent
  wasCancelled: () => boolean
} {
  let stopped = false
  let cancelledBeforeStop = false
  return {
    tabIntent: {
      ...intent,
      stop: () => {
        if (!stopped) {
          cancelledBeforeStop = intent.moved()
          stopped = true
        }
        intent.stop()
      }
    },
    wasCancelled: () => (stopped ? cancelledBeforeStop : intent.moved()) || intent.linkOpened()
  }
}

/** Starts and opens a fresh side chat for the bot named by an `orca://bot/<botId>?new=side` link. */
export async function openBotLinkSideChat(botId: string): Promise<void> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const { tabIntent, wasCancelled } = trackTabOpenIntent(intent)
  try {
    const resolution = await resolveBotLinkCachedOrRefresh(botId)
    if (!resolution || intent.moved()) {
      logBotDeepLinkOutcome('new-side-chat', 'cancelled', { botId })
      return
    }
    if (resolution.kind === 'missing') {
      logBotDeepLinkOutcome('new-side-chat', 'missing', { botId })
      return
    }
    if (resolution.kind !== 'open') {
      sayNotOpened(resolution)
      logBotDeepLinkOutcome('new-side-chat', 'failed', { botId })
      return
    }
    const { bot } = resolution.match
    const { sessionId } = await callBotRpc<{ sessionId: string }>(bot, 'bots.session.start', {
      botId: bot.id
    })
    if (intent.moved()) {
      logBotDeepLinkOutcome('new-side-chat', 'cancelled', { botId, sessionId })
      return
    }
    const opened = await openBotChatTab(bot, sessionId, tabIntent)
    logBotDeepLinkOutcome(
      'new-side-chat',
      opened ? 'opened' : wasCancelled() ? 'cancelled' : 'failed',
      { botId, sessionId }
    )
  } catch (error) {
    if (wasCancelled()) {
      logBotDeepLinkOutcome('new-side-chat', 'cancelled', { botId })
      return
    }
    toast.error(botErrorMessage(error))
    logBotDeepLinkOutcome('new-side-chat', 'failed', { botId }, error)
  } finally {
    intent.stop()
  }
}
