// A bot's chats in the host list, from the model the desktop sidebar draws: each chat that replies,
// waits on the owner or is unread, and Home Chat once it has workers (the bot's row opens Home
// itself), then (while it is open) its workers' lines and their paging.
import {
  botChatFoldKey,
  chatIsGoing,
  type BotChatFold,
  type BotChatTreeChat
} from '../../../src/shared/bots/bot-chat-tree'
import { botLiveWorkspaceIds } from '../../../src/shared/bots/bot-sidebar-chat-groups'
import { buildBotSidebarTree } from '../../../src/shared/bots/bot-sidebar-tree'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileBotChatLineFacts } from './host-bot-row-facts'
import type { HostBotWorkerBranch } from './host-bot-worker-lines'
import type { HostBotChatTree } from './bot-chat-tree-reads'
import { getWorktreeRowIdentity } from '../worktree/row-presentation/worktree-host-row-identity'

import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { asHostWorktree } from '../worktree/catalog/host-worktree-from-row'
import { placeLinkedWorkspaces } from '../../../src/shared/bots/bot-linked-workspace-placement'
import { isWorktreeRetiredByRemoval } from '../../../src/shared/worktree/removal/removal-visibility'

export function placeHostBotChatTree(
  tree: HostBotChatTree | 'loading' | undefined,
  rows: readonly Worktree[],
  hostId: ExecutionHostId,
  hostOf: (row: Worktree) => ExecutionHostId
) {
  if (!tree || tree === 'loading' || !tree.workspaceLinks?.length) {
    return { tree }
  }
  const placement = placeLinkedWorkspaces(tree.workspaceLinks, rows, tree.workspaceChats, (row) =>
    hostOf(row) === hostId &&
    !row.isArchived &&
    !row.isMainWorktree &&
    !row.parentWorktreeId &&
    !row.workspaceLineage &&
    !row.crossStoreParent &&
    (!row.botOwner || row.botOwner.released) &&
    !isWorktreeRetiredByRemoval(row)
      ? { id: row.worktreeId, instanceId: row.worktreeInstanceId }
      : undefined
  )
  return {
    tree: { ...tree, workspaceChats: placement.workspaceChats },
    linkedRoots: placement.roots.map((row) => asHostWorktree(row, hostId)),
    linkedChats: placement.linkedChats
  }
}

/** A chat the list shows under its bot: one that needs a look now, or Home Chat holding workers,
 *  which fold under it as any chat's do. Home alone is the bot's own row. */
function listsUnderBot(chat: BotChatTreeChat, hasWorkers: boolean): boolean {
  if (chat.origin === 'home') {
    return hasWorkers && !chat.closed
  }
  return chatIsGoing(chat) || chat.unread || chat.unseen === true
}

/** The bot's chat rows and their lines; null while it has no chats read (an older host, or not yet),
 *  so the bot keeps its flat workspace lines. */
export function hostBotChatItems(args: {
  tree: HostBotChatTree | 'loading' | undefined
  linkedChats?: ReadonlySet<string>
  /** The bot's shown workers in the list's order, placed (host pills, dimming). */
  branches: readonly HostBotWorkerBranch[]
  /** The bot's home row, which its chat and paging rows are drawn over. */
  home: WorkspaceListItem
  homeIdentity: string
  hostKey: string
  botId: string
  folds: Readonly<Record<string, BotChatFold>>
  steps: Readonly<Record<string, number>>
  dimmed: boolean
}): WorkspaceListItem[] | null {
  const { tree, home, hostKey, botId } = args
  if (tree === 'loading') {
    return []
  }
  if (!tree || tree.chats.length === 0) {
    return null
  }
  const dim = args.dimmed ? { dimmed: true as const } : {}
  const keyOf = (chatId: string) => botChatFoldKey(hostKey, botId, chatId)
  const view = buildBotSidebarTree({
    chats: tree.chats,
    workspaces: args.branches,
    workspaceChats: tree.workspaceChats,
    linkedChats: args.linkedChats,
    foldOf: (chatId) => args.folds[keyOf(chatId)],
    stepsOf: (chatId) => args.steps[keyOf(chatId)] ?? 0,
    activeLine: args.branches.find((branch) => branch.lines.some((line) => line.row.isActive))
  })
  const lineItems = (
    branch: HostBotWorkerBranch,
    note: MobileBotChatLineFacts['note'] | undefined
  ): WorkspaceListItem[] =>
    branch.lines.map((line, index) => ({
      row: line.row,
      view: {
        ...line.view,
        sectionListKey: `bot-workspace:${args.homeIdentity}:${getWorktreeRowIdentity(line.row)}`,
        botChatLine: {
          depth: line.view.projectGroupDepth ?? 1,
          // The note is the worker's own; its children carry none.
          ...(index === 0 && note ? { note } : {})
        }
      }
    }))
  const items: WorkspaceListItem[] = []
  // Lines of the chats left out lead, so none reads as a listed chat's.
  const leftOut: WorkspaceListItem[] = []
  const liveIds = botLiveWorkspaceIds(tree.chats)
  for (const chatView of view.chats) {
    const { chat } = chatView
    if (!listsUnderBot(chat, chatView.lines.length > 0) && !args.linkedChats?.has(chat.chatId)) {
      // A chat left out (a quiet one) still lists its live and open workers, flat under the bot,
      // so one waiting on you can be reached.
      for (const branch of chatView.lines) {
        if (branch.lines.some((line) => liveIds.has(line.row.worktreeId) || line.row.isActive)) {
          leftOut.push(...lineItems(branch, view.notes.get(branch.id)))
        }
      }
      continue
    }
    items.push({
      row: home.row,
      view: {
        sectionListKey: `bot-chat:${args.homeIdentity}:${chat.chatId}`,
        botChat: {
          hostKey,
          botId,
          chat,
          foldable: chatView.foldable,
          open: chatView.open,
          trailing: chatView.trailing
        },
        ...dim
      }
    })
    if (!chatView.open) {
      continue
    }
    for (const branch of chatView.lines) {
      items.push(...lineItems(branch, view.notes.get(branch.id)))
    }
    if (chatView.paging || chatView.steps > 0) {
      items.push({
        row: home.row,
        view: {
          sectionListKey: `bot-chat-paging:${args.homeIdentity}:${chat.chatId}`,
          botChatPaging: {
            stepsKey: keyOf(chat.chatId),
            steps: chatView.steps,
            paging: chatView.paging
          },
          ...dim
        }
      })
    }
  }
  for (const branch of view.stray) {
    items.push(...lineItems(branch, view.notes.get(branch.id)))
  }
  return [...leftOut, ...items]
}
