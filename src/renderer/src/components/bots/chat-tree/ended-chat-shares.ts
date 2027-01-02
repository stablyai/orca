// Chats shared with this account that were taken back while their tab was open here. The bot's computer
// says so in the tab list that no longer has the tab; the Home Chat then says it too, and opens if that
// tab was in front.
import { openBotHomeTab } from '@/lib/bot-home-open'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import {
  watchAppliedTabLists,
  type TabListFrames
} from '@/runtime/web-session-tabs-sync/snapshots/applied-tab-lists'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { createListenerSet } from '#shared/collections/listener-set'

type EndedChatShare = { bot: BotRef; worktree: string; sessionId: string; title: string }

const listeners = createListenerSet()
let ended: readonly EndedChatShare[] = []

export const readEndedChatShares = (): readonly EndedChatShare[] => ended
export const subscribeToEndedChatShares = listeners.subscribe

function setEnded(next: readonly EndedChatShare[]): void {
  if (next.length !== ended.length || next.some((share, index) => share !== ended[index])) {
    ended = next
    listeners.notify()
  }
}

/** Runs before the lists are applied, while the tabs they close are still open here; its result after. */
function endTakenBackChats(frames: TabListFrames): () => void {
  const lists = frames.flatMap(({ source, decision, environmentId }) =>
    decision.apply && source && (ended.length > 0 || source.chatsTakenBack)
      ? [{ ...source, hostId: toRuntimeExecutionHostId(environmentId) }]
      : []
  )
  if (lists.length === 0) {
    return () => {}
  }
  const state = useAppStore.getState()
  const front = selectFrontTab(state)
  const closing = lists.flatMap(({ hostId, worktree, chatsTakenBack }) => {
    const bot = chatsTakenBack ? findBotByWorkspace(readBots(), worktree, hostId) : null
    const lost = new Set(chatsTakenBack)
    return (bot ? (state.unifiedTabsByWorktree[worktree] ?? []) : []).flatMap((tab) =>
      bot && lost.has(tab.entityId) && (tab.executionHostId ?? hostId) === hostId
        ? [
            {
              tab,
              worktree,
              bot,
              sessionId: tab.entityId,
              title: tab.customLabel?.trim() || tab.label
            }
          ]
        : []
    )
  })
  return () => {
    const tabs = useAppStore.getState().unifiedTabsByWorktree
    const gone = closing.filter(
      ({ tab, worktree }) => !tabs[worktree]?.some(({ id }) => id === tab.id)
    )
    // Shared with them again, as the same list has it back, or lost once more.
    const isOver = ({ bot, worktree, sessionId }: EndedChatShare) =>
      gone.some((chat) => chat.sessionId === sessionId && isSameBot(chat.bot, bot)) ||
      lists.some(
        (list) =>
          list.hostId === bot.hostId &&
          list.worktree === worktree &&
          list.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === sessionId)
      )
    // One line for a chat open in two tabs.
    const said = [...new Map(gone.map((chat) => [chat.sessionId, chat])).values()]
    setEnded([...ended.filter((share) => !isOver(share)), ...said])
    const inFront = gone.find(({ tab }) => tab.id === front?.id)
    if (inFront) {
      void openBotHomeTab(inFront.bot)
    }
  }
}

export function installEndedChatShares(): () => void {
  watchAppliedTabLists(isBotChatSharingReleased() ? endTakenBackChats : null)
  return () => watchAppliedTabLists(null)
}

export function dismissEndedChatShare(share: EndedChatShare): void {
  setEnded(ended.filter((entry) => entry !== share))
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
        setEnded(ended.filter(({ bot }) => !isSameBot(bot, home)))
      }
    },
    () => {}
  )
}
