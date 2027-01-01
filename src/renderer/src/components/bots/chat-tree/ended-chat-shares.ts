// Chats shared with this account that were taken back while their tab was open here. The bot's computer
// says so in the tab list that no longer has the tab; the Home Chat then says it too, and opens if that
// tab was in front.
import { openBotHomeTab } from '@/lib/bot-home-open'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import { findBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import {
  watchAppliedTabLists,
  type AppliedTabList
} from '@/runtime/web-session-tabs-sync/snapshots/applied-tab-lists'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { createListenerSet } from '#shared/collections/listener-set'

type EndedChatShare = { bot: BotRef; sessionId: string; title: string }

const listeners = createListenerSet()
let ended: readonly EndedChatShare[] = []

export const readEndedChatShares = (): readonly EndedChatShare[] => ended
export const subscribeToEndedChatShares = listeners.subscribe

function setEnded(next: readonly EndedChatShare[]): void {
  if (next !== ended) {
    ended = next
    listeners.notify()
  }
}

const keepEnded = (keep: (share: EndedChatShare) => boolean): void =>
  setEnded(ended.every(keep) ? ended : ended.filter(keep))

/** Runs before the lists are applied, while the tabs they close are still open here; its result after. */
function endTakenBackChats(lists: readonly AppliedTabList[]): () => void {
  const isListed = ({ sessionId }: EndedChatShare) =>
    lists.some(({ tabs }) =>
      tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === sessionId)
    )
  if (ended.length > 0) {
    // Shared with them again.
    keepEnded((share) => !isListed(share))
  }
  if (!lists.some(({ chatsTakenBack }) => chatsTakenBack)) {
    return () => {}
  }
  const state = useAppStore.getState()
  const front = selectFrontTab(state)
  const closing = lists.flatMap(({ worktree, chatsTakenBack = [] }) =>
    (state.unifiedTabsByWorktree[worktree] ?? []).flatMap((tab) => {
      const bot =
        tab.contentType === 'agent-session' && chatsTakenBack.includes(tab.entityId)
          ? findBotForChatTab(readBots(), worktree, tab.executionHostId, () => false)
          : null
      return bot ? [{ bot, tab }] : []
    })
  )
  return () => {
    if (closing.length === 0) {
      return
    }
    setEnded([
      ...ended,
      ...closing.map(({ bot, tab }) => ({
        bot: { id: bot.id, hostId: bot.hostId },
        sessionId: tab.entityId,
        title: tab.customLabel ?? tab.label
      }))
    ])
    const inFront = closing.find(({ tab }) => tab.id === front?.id)
    if (inFront) {
      void openBotHomeTab(inFront.bot)
    }
  }
}

export const installEndedChatShares = (): (() => void) => watchAppliedTabLists(endTakenBackChats)

export function dismissEndedChatShare(share: EndedChatShare): void {
  keepEnded((entry) => entry !== share)
}

/** A message that went out in a bot's Home Chat has moved on from them. */
export function clearEndedChatSharesOnceSent(
  homeSessionId: string,
  sent: boolean | 'queued' | Promise<boolean>
): void {
  if (ended.length === 0) {
    return
  }
  void Promise.resolve(sent).then(
    (ok) => {
      const home = ok && readBots().find((bot) => bot.chatSessionId === homeSessionId)
      if (home) {
        keepEnded(({ bot }) => !isSameBot(bot, home))
      }
    },
    () => {}
  )
}
