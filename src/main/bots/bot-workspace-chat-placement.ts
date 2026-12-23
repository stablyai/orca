import type { Bot } from '../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '../../shared/bots/bot-chat-tree'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botWorkspaceHostKey } from '../../shared/bots/bot-workspace-chats'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

export type WorkspaceChatPlacements = NonNullable<Bot['workspaceChatPlacements']>

export function editWorkspaceChatPlacement(bot: Bot, instanceId: string, chatId: string | null) {
  const entries = bot.workspaceChatPlacements ?? []
  if ((entries.find((entry) => entry.instanceId === instanceId)?.chatId ?? null) === chatId) {
    return null
  }
  const others = entries.filter((entry) => entry.instanceId !== instanceId)
  return { workspaceChatPlacements: chatId === null ? others : [...others, { instanceId, chatId }] }
}

export function availablePlacementChats(chats: readonly BotChatTreeChat[]): Set<string> {
  return new Set(
    chats.flatMap((chat) =>
      chat.chatId && !chat.closed && !isBotGroupMemberSession(chat.chatId) ? [chat.chatId] : []
    )
  )
}

// Only edit the owner's fresh projection. The host tree and its workers are shared with other readers.
export function applyWorkspaceChatPlacements(
  view: BotChatTreeRead,
  placements: WorkspaceChatPlacements,
  worktrees: ReadonlySet<string>,
  instanceOf: (id: string) => string | undefined
): void {
  const available = availablePlacementChats(view.chats)
  const byInstance = new Map(placements.map(({ instanceId, chatId }) => [instanceId, chatId]))
  const listed = new Set<string>()
  for (const id of worktrees) {
    const instance = instanceOf(id)
    const chatId = instance && byInstance.get(instance)
    if (!chatId || !available.has(chatId)) {
      continue
    }
    view.workspaceChats[id] = chatId
    view.workspaceChatsByHost ??= {}
    view.workspaceChatsByHost[botWorkspaceHostKey(LOCAL_EXECUTION_HOST_ID, id)] = chatId
    listed.add(chatId)
  }
  for (const chat of view.chats) {
    if (listed.has(chat.chatId)) {
      chat.hasPlacedWorkspace = true
    }
  }
}
