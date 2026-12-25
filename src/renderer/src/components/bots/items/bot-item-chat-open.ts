import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  cancelPendingChatOpen,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import {
  defaultDeps,
  openExistingStructuredSession
} from '@/lib/agent-session/open/open-existing-structured-session'
import { watchChatOpenPickFence } from '@/lib/agent-session/open/chat-open-still-wanted'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-identity'
import { ownerWindowKeyOfAgentSession } from '@/lib/workspace/ownership/window-ownership-client'
import { cancelNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotItemChatOpenTargetResult } from '#shared/rpc-contract/bots-items-params'
import { markSeen, openBotSession } from '@/components/bots/bot-session-open'
import { botItemChatTarget } from '@/components/bots/items/bot-item-chat-target'
import { openBotItem } from '@/components/bots/items/bot-item-open'

const OPEN_TARGET_TIMEOUT_MS = 2_000

/** Opens an item's chat, or the current Home Chat once the Home Chat it came from closed. Opens
 *  nothing when the user went elsewhere (or `signal` aborted) while its host was asked. */
export async function openBotItemChat(
  bot: Bot,
  item: Pick<BotItem, 'uid' | 'chat'>,
  sessionId: string,
  signal: AbortSignal,
  onOpened: (() => void) | null
): Promise<void> {
  return withItemChatTarget(bot, item, sessionId, (resolved) => {
    if (!signal.aborted) {
      openBotSession(bot, resolved)
      onOpened?.()
    }
  })
}

/** Stop waiting for an item as soon as another open, workspace or tab takes over. */
export async function withBotItemOpenIntent<T>(
  open: (current: () => boolean) => Promise<T>
): Promise<T> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const worktreeId = useAppStore.getState().activeWorktreeId
  const picks = worktreeId ? watchChatOpenPickFence({ worktreeId }) : null
  picks?.setSessionId(null)
  try {
    return await open(() => !intent.moved() && (!picks || picks.stillWanted()))
  } finally {
    picks?.stop()
    intent.stop()
  }
}

async function withItemChatTarget(
  bot: Bot,
  item: Pick<BotItem, 'uid' | 'chat'>,
  sessionId: string,
  open: (target: string) => void | Promise<void>
): Promise<void> {
  const { id, kind, gone, wasHome } = item.chat
  // A replaced Home Chat reads as a plain chat, or still as Home on a page read before the change.
  const mayBeOldHome =
    (kind === 'chat' && wasHome !== false) || (kind === 'home' && id !== bot.chatSessionId)
  if (gone || !mayBeOldHome) {
    return open(sessionId)
  }
  return withBotItemOpenIntent(async (current) => {
    // An older or unreachable host cannot say; the saved chat opens then.
    const target = await callBotRpc<BotItemChatOpenTargetResult>(
      bot,
      'bots.items.chatOpenTarget',
      { item: item.uid },
      { timeoutMs: OPEN_TARGET_TIMEOUT_MS }
    ).catch(() => null)
    if (current()) {
      await open(target?.sessionId ?? sessionId)
    }
  })
}

/** The workspace is already open. Reveal the conversation locally, leaving focus in the item. */
export function openBotItemWithChat(
  bot: Bot,
  uid: string,
  item: BotItem | undefined,
  current: () => boolean
): void {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  cancelNativeChatComposerFocus()
  openBotItem(bot, uid)
  if (!item || item.owner.botId !== bot.id || item.chat.kind === 'automation') {
    return
  }
  const chat = botItemChatTarget(bot, item)
  if (!chat.sessionId) {
    return
  }
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  void withItemChatTarget(bot, item, chat.sessionId, async (sessionId) => {
    if (!sessionId || !current()) {
      return
    }
    const intent = watchChatOpenIntent()
    const wanted = () => current() && !intent.moved()
    // Restore like openBotChatTab, but never route away from the item's workspace or window.
    const restore = async (id: string) => {
      const outcome = await openExistingStructuredSession(
        { workspaceId, sessionId: id },
        {
          target: botTarget(bot),
          current: () =>
            wanted() &&
            ownerWindowKeyOfAgentSession(workspaceId, id, bot.hostId) === currentWindowKey(),
          deps: {
            ...defaultDeps,
            activate: (target) =>
              target.worktreeId === workspaceId &&
              intent.navigate(() => defaultDeps.activate({ ...target, focusComposer: false }))
          },
          present: () => {}
        }
      )
      if (outcome === 'activated') {
        void markSeen(bot, [id])
      }
      return outcome
    }
    try {
      if ((await restore(sessionId)) === 'gone' && wanted()) {
        const latest = readHostBots(bot.hostId).find((entry) => entry.id === bot.id) ?? bot
        const home = latest.chatSessionId
        if (home && home !== sessionId) {
          await restore(home)
        }
      }
    } finally {
      intent.stop()
    }
  }).catch(() => {
    // The item stays usable even if its chat could not be restored.
  })
}
