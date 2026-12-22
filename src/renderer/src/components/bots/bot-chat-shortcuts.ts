import { toast } from 'sonner'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { Bot } from '../../../../shared/bot-types'
import { orderBotChats } from '../../../../shared/bots/bot-chat-tree'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { botHomePlaceholderId } from '../../../../shared/bots/bot-home-of'
import { isBotHomeTab, isHostedBotChatTab } from '../../../../shared/bots/bot-home-tab'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { botErrorMessage } from './bot-presentation'
import { openBotSession } from './bot-session-open'
import { findBotByWorkspace, findBotForChatTab } from './bot-workspace'
import { readBotChats } from './use-bot-chat-tree'
import { startBotSideChat } from './use-bot-new-chat-launch'
import { openWorkspaceHomeChatRow, resolveWorkspaceAction } from './workspace-agent-target'

/** The bot whose page is on screen, a teammate's view of it included; null anywhere else. */
export type ShownBot = { bot: Bot; workspaceId: string; front: Tab | null }

export function readShownBot(): ShownBot | null {
  const state = useAppStore.getState()
  if (
    !readBotsEnabled() ||
    state.activeView !== 'terminal' ||
    selectWorktreeCreationSurfaceShown(state)
  ) {
    return null
  }
  const front = selectFrontTab(state)
  const workspaceId = front?.worktreeId ?? state.activeWorktreeId
  if (!workspaceId) {
    return null
  }
  const bots = readBots()
  let bot: Bot | null
  if (front?.contentType === 'agent-session') {
    const hostlessLocal = hostlessChatsAreLocal(state, workspaceId)
    bot = findBotForChatTab(bots, workspaceId, front.executionHostId, hostlessLocal)
  } else if (isPersonWorkspaceKey(workspaceId)) {
    bot = findBotByWorkspace(bots, workspaceId)
  } else {
    // Two hosts' bots can share a workspace id, so an unknown host names no bot.
    const hostId = getKnownExecutionHostIdForWorktree(state, workspaceId)
    bot = hostId && findBotByWorkspace(bots, workspaceId, hostId)
  }
  return bot ? { bot, workspaceId, front } : null
}

export function startShownBotSideChat({ bot, workspaceId }: ShownBot): void {
  startBotSideChat(bot, bot.agent, workspaceId)
}

export function openShownBotHome({ bot, workspaceId }: ShownBot): void {
  const { homeSessionId, person } = resolveWorkspaceAction(bot, workspaceId)
  const homeRow =
    homeSessionId ?? (person === 'owner' ? '' : botHomePlaceholderId(person.accountId))
  void openWorkspaceHomeChatRow(bot, homeRow, workspaceId).catch(
    (error: unknown) => void toast.error(botErrorMessage(error))
  )
}

/** The bot's open side chats as the sidebar orders them; ones its last read missed follow in tab order. */
function openSideChatIds({ bot, workspaceId }: ShownBot): string[] {
  const state = useAppStore.getState()
  const hostlessLocal = hostlessChatsAreLocal(state, workspaceId)
  const open = new Set<string>(
    (state.unifiedTabsByWorktree[workspaceId] ?? []).flatMap((tab) =>
      isHostedBotChatTab(tab, bot, hostlessLocal) &&
      !isBotHomeTab(tab, bot) &&
      !isBotGroupMemberSession(tab.entityId)
        ? [tab.entityId]
        : []
    )
  )
  const listed: string[] = []
  for (const { chatId, liveSessionId, closed } of orderBotChats(readBotChats(bot))) {
    // A chat continued by /clear can be open here under its successor's id.
    for (const id of liveSessionId ? [chatId, liveSessionId] : [chatId]) {
      // The sidebar leaves out a chat that ended, though its tab can still be open.
      if (open.delete(id) && !closed) {
        listed.push(id)
      }
    }
  }
  return [...listed, ...open]
}

/** Steps through Home and the open side chats, wrapping; from a tab that is no chat it enters at the near end. */
export function stepShownBotChat(shown: ShownBot, direction: -1 | 1): void {
  const { bot, workspaceId, front } = shown
  const sideChats = openSideChatIds(shown)
  const count = sideChats.length + 1
  const current = !front
    ? -1
    : isBotHomeTab(front, bot)
      ? 0
      : sideChats.indexOf(front.entityId) + 1 || -1
  const next =
    current === -1 ? (direction === 1 ? 0 : count - 1) : (current + direction + count) % count
  if (next === current) {
    return
  }
  if (next === 0) {
    openShownBotHome(shown)
  } else {
    openBotSession(bot, sideChats[next - 1]!, workspaceId)
  }
}
