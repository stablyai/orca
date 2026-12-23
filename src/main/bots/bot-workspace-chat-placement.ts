import type { Bot } from '../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '../../shared/bots/bot-chat-tree'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botWorkspaceHostKey } from '../../shared/bots/bot-workspace-chats'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

export type WorkspaceChatPlacements = NonNullable<Bot['workspaceChatPlacements']>

export function editWorkspaceChatPlacement(bot: Bot, instanceId: string, chatId: string | null) {
  const entries = { ...bot.workspaceChatPlacements }
  if ((entries[instanceId] ?? null) === chatId) {
    return null
  }
  if (chatId === null) {
    delete entries[instanceId]
  } else {
    entries[instanceId] = chatId
  }
  return { workspaceChatPlacements: entries }
}

export function availablePlacementChats(chats: readonly BotChatTreeChat[]): Set<string> {
  return new Set(
    chats.flatMap((chat) =>
      chat.chatId && !chat.closed && !isBotGroupMemberSession(chat.chatId) ? [chat.chatId] : []
    )
  )
}

export type WorkspaceChatPlacementSelection = {
  placements: WorkspaceChatPlacements
  instanceOf: (id: string) => string | undefined
}

export function placedWorkspaceChatTargets(
  placements: WorkspaceChatPlacements,
  worktrees: ReadonlySet<string>,
  instanceOf: (id: string) => string | undefined
): Map<string, string> {
  const targets = new Map<string, string>()
  for (const id of worktrees) {
    const instance = instanceOf(id)
    const chatId = instance ? placements[instance] : undefined
    if (chatId) {
      targets.set(id, chatId)
    }
  }
  return targets
}

export function preservedWorkspaceChats(
  selection: WorkspaceChatPlacementSelection | undefined,
  worktrees: ReadonlySet<string>
): ReadonlySet<string> {
  return new Set(
    selection
      ? placedWorkspaceChatTargets(selection.placements, worktrees, selection.instanceOf).values()
      : []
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
  const targets = placedWorkspaceChatTargets(placements, worktrees, instanceOf)
  const listed = new Set<string>()
  for (const [id, chatId] of targets) {
    if (!available.has(chatId)) {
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
