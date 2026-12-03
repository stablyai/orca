import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '../../../../../shared/bots/bot-chat-tree'
import { isBotHome } from '../../../../../shared/bots/bot-homes'
import {
  isLiveBotItemWorker,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { HOME_CHAT_TITLE } from '../../../../../shared/bots/bot-chat-tree-model'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget,
  type NotesSendAgentTargetState
} from './notes-send-agent-targets'

export type ParentBotLinkedItem = {
  uid: string
  number: number
  title: string
  status: BotItemStatus
  chatId: string
  chatTitle: string | null
  chatKind: BotItem['chat']['kind']
  chatGone: boolean
}

export type ParentBotNotesSendTarget = {
  bot: Bot
  targetWorktreeId: string
  /** Resolved chat session id to send to; null means Home Chat has not been created yet. */
  sessionId: string | null
  chatTitle: string
  isHomeChat: boolean
  liveState: 'replying' | 'needs-you' | 'idle'
  linkedItem: ParentBotLinkedItem | null
  status: 'eligible' | 'disabled'
  disabledReason?: string
}

export type SiblingNotesSendAgentTarget = NotesSendAgentTarget & {
  targetWorktreeId: string
  targetHostId?: ExecutionHostId
  workspaceLabel: string
  branch: string | null
}

/** Nearest ancestor folder that is a bot home, ignoring `hideBotCreatedWorkspaces`. */
export function findParentBotAndHome(
  folders: readonly FolderWorkspace[],
  bots: readonly Bot[]
): { bot: Bot; home: FolderWorkspace } | null {
  for (const folder of folders) {
    for (const bot of bots) {
      if (isBotHome(folder, bot)) {
        return { bot, home: folder }
      }
    }
  }
  return null
}

/**
 * Resolves the Bot item linked to a child worktree.
 * Matches dispatch links directly via `link.worktreeId`, falling back to matching `chatTree`
 * worker dispatch ids when connected to an older host that omits `link.worktreeId`.
 */
export function resolveBotItemForWorktree(
  worktreeId: string,
  items: readonly BotItem[] | null | undefined,
  chatTree?: Pick<BotChatTreeRead, 'chats'> | null
): ParentBotLinkedItem | null {
  if (!items || items.length === 0) {
    return null
  }
  const worktreeDispatchIds = new Set<string>()
  for (const chat of chatTree?.chats ?? []) {
    for (const worker of [...chat.running, ...chat.finished]) {
      if (worker.worktreeId === worktreeId && worker.dispatchId) {
        worktreeDispatchIds.add(worker.dispatchId)
      }
    }
  }

  type Candidate = { item: BotItem; open: boolean; live: boolean }
  const matches: Candidate[] = []
  for (const item of items) {
    let matched = false
    let live = false
    for (const link of item.links) {
      if (link.kind !== 'dispatch') {
        continue
      }
      const directMatch = link.worktreeId === worktreeId
      const fallbackMatch =
        link.worktreeId === undefined &&
        (worktreeDispatchIds.has(link.ref) ||
          (link.latest !== null && worktreeDispatchIds.has(link.latest)))
      if (directMatch || fallbackMatch) {
        matched = true
        if (isLiveBotItemWorker(link.state)) {
          live = true
        }
      }
    }
    if (matched) {
      matches.push({ item, open: isOpenBotItemStatus(item.status), live })
    }
  }

  if (matches.length === 0) {
    return null
  }
  matches.sort(
    (a, b) =>
      Number(b.open) - Number(a.open) ||
      Number(b.live) - Number(a.live) ||
      b.item.lastActivityAt - a.item.lastActivityAt ||
      b.item.number - a.item.number
  )
  const best = matches[0].item
  return {
    uid: best.uid,
    number: best.number,
    title: best.title,
    status: best.status,
    chatId: best.chat.id,
    chatTitle: best.chat.title,
    chatKind: best.chat.kind,
    chatGone: best.chat.gone === true
  }
}

function liveSessionOfChat(chat: BotChatTreeChat): string | null {
  const sessionId = chat.liveSessionId ?? chat.chatId
  return sessionId.trim() ? sessionId : null
}

/**
 * Resolves the Parent Bot send target for a child worktree.
 * Chat routing priority: linked item's active chat > workspace's originating chat > Home Chat.
 */
export function deriveParentBotSendTarget(input: {
  bot: Bot
  sourceWorktreeId: string
  chatTree: Pick<BotChatTreeRead, 'chats' | 'workspaceChats'> | null
  linkedItem: ParentBotLinkedItem | null
  hostOffline: boolean
}): ParentBotNotesSendTarget {
  const { bot, sourceWorktreeId, chatTree, linkedItem, hostOffline } = input
  const targetWorktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const chats = chatTree?.chats ?? []
  const chatById = new Map(chats.map((chat) => [chat.chatId, chat]))

  let sessionId: string | null = null
  let chatTitle: string = HOME_CHAT_TITLE
  let isHomeChat = true
  let liveState: 'replying' | 'needs-you' | 'idle' = 'idle'

  const selectChat = (chat: BotChatTreeChat): boolean => {
    if (chat.closed) {
      return false
    }
    const resolved = liveSessionOfChat(chat)
    if (!resolved) {
      return false
    }
    sessionId = resolved
    chatTitle = chat.title.trim() || (chat.origin === 'home' ? HOME_CHAT_TITLE : chat.chatId)
    isHomeChat = chat.origin === 'home'
    liveState = chat.live
    return true
  }

  let routed = false
  if (linkedItem && !linkedItem.chatGone) {
    const itemChat = chatById.get(linkedItem.chatId)
    if (itemChat) {
      routed = selectChat(itemChat)
    } else if (!chatTree && linkedItem.chatId.trim()) {
      // Tree has not loaded yet: trust the item's recorded owning chat.
      sessionId = linkedItem.chatId
      chatTitle =
        linkedItem.chatTitle?.trim() ||
        (linkedItem.chatKind === 'home' ? HOME_CHAT_TITLE : linkedItem.chatId)
      isHomeChat = linkedItem.chatKind === 'home'
      routed = true
    }
  }

  if (!routed) {
    const originatingChatId = chatTree?.workspaceChats[sourceWorktreeId]
    const originatingChat = originatingChatId ? chatById.get(originatingChatId) : undefined
    if (originatingChat) {
      routed = selectChat(originatingChat)
    }
  }

  if (!routed) {
    const homeChat = chats.find((chat) => chat.origin === 'home' && !chat.closed)
    if (homeChat) {
      selectChat(homeChat)
    }
    if (!sessionId) {
      sessionId = bot.chatSessionId?.trim() ? bot.chatSessionId : null
      chatTitle = HOME_CHAT_TITLE
      isHomeChat = true
      liveState = homeChat?.live ?? 'idle'
    }
  }

  const disabledReason = hostOffline
    ? 'Bot host is offline'
    : bot.paused
      ? 'Bot is paused'
      : undefined

  return {
    bot,
    targetWorktreeId,
    sessionId,
    chatTitle,
    isHomeChat,
    liveState,
    linkedItem,
    status: disabledReason ? 'disabled' : 'eligible',
    ...(disabledReason ? { disabledReason } : {})
  }
}

/** Flattens direct children and nested descendants under a bot's home folder, excluding the source workspace. */
export function collectSiblingWorkspaces(input: {
  sourceWorktreeId: string
  sourceHostId?: ExecutionHostId
  childWorktrees: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  extraWorktrees?: readonly Worktree[]
}): Worktree[] {
  const {
    sourceWorktreeId,
    sourceHostId,
    childWorktrees,
    lineageChildrenByParentIdentity,
    extraWorktrees = []
  } = input
  const sourceIdentity = getWorktreeHostIdentity({ id: sourceWorktreeId, hostId: sourceHostId })
  const seen = new Set<string>()
  const result: Worktree[] = []

  const add = (worktree: Worktree): void => {
    if (worktree.isArchived) {
      return
    }
    const identity = getWorktreeHostIdentity(worktree)
    if (identity === sourceIdentity || worktree.id === sourceWorktreeId || seen.has(identity)) {
      return
    }
    seen.add(identity)
    result.push(worktree)
  }

  for (const child of childWorktrees) {
    add(child)
  }
  for (const descendants of lineageChildrenByParentIdentity.values()) {
    for (const child of descendants) {
      add(child)
    }
  }
  for (const extra of extraWorktrees) {
    add(extra)
  }
  return result
}

function worktreeLabel(worktree: Pick<Worktree, 'displayName' | 'branch' | 'path' | 'id'>): string {
  const display = worktree.displayName.trim()
  if (display) {
    return display
  }
  const branch = worktree.branch.replace(/^refs\/heads\//, '').trim()
  if (branch && branch !== 'HEAD') {
    return branch
  }
  const leaf = worktree.path.split(/[\\/]/).findLast((part) => part.length > 0)
  return leaf || worktree.id
}

/** Derives sendable agent targets across sibling child workspaces under the same Bot. */
export function deriveSiblingWorktreeSendTargets(input: {
  state: NotesSendAgentTargetState
  siblingWorktrees: readonly Worktree[]
  chatNames: StructuredChatTabNames
}): SiblingNotesSendAgentTarget[] {
  const { state, siblingWorktrees, chatNames } = input
  const targets: SiblingNotesSendAgentTarget[] = []
  const seenPanes = new Set<string>()

  for (const sibling of siblingWorktrees) {
    const rawTargets = deriveNotesSendAgentTargets(state, sibling.id, chatNames)
    const label = worktreeLabel(sibling)
    const cleanBranch = sibling.branch.replace(/^refs\/heads\//, '').trim()
    const branch = cleanBranch && cleanBranch !== 'HEAD' ? cleanBranch : null
    for (const target of rawTargets) {
      const dedupeKey = `${sibling.hostId ?? 'local'}\u0000${sibling.id}\u0000${target.paneKey}`
      if (seenPanes.has(dedupeKey)) {
        continue
      }
      seenPanes.add(dedupeKey)
      targets.push({
        ...target,
        messageTarget:
          target.messageTarget.kind === 'terminal'
            ? { ...target.messageTarget, worktreeId: sibling.id }
            : target.messageTarget.kind === 'structured-session'
              ? {
                  ...target.messageTarget,
                  worktreeId: sibling.id,
                  delivery: 'queue-if-active'
                }
              : target.messageTarget,
        targetWorktreeId: sibling.id,
        ...(sibling.hostId ? { targetHostId: sibling.hostId } : {}),
        workspaceLabel: label,
        branch
      })
    }
  }

  return targets.sort((a, b) => Number(b.status === 'eligible') - Number(a.status === 'eligible'))
}
