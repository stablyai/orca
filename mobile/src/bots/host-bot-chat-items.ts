// A bot's chats in the host list, from the model the desktop sidebar draws: Home Chat, open tabs
// and side chats with active workers, then (while it is open) its workers' lines and their paging.
import {
  botChatFoldKey,
  botOwnChatTree,
  type BotChatFold,
  type BotChatWorkspaceLink
} from '../../../src/shared/bots/chat-tree/bot-chat-tree'
import { buildBotSidebarTree } from '../../../src/shared/bots/sidebar/bot-sidebar-tree'
import {
  botSidebarListedChats,
  type BotLineLive
} from '../../../src/shared/bots/sidebar/bot-sidebar-chat-groups'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileBotChatLineFacts } from './host-bot-row-facts'
import type { HostBotWorkerBranch } from './work/host-bot-worker-lines'
import type { BotRowLineChat } from '../../../src/shared/bots/sidebar/bot-row-line'
import type { HostBotChatTree } from './chat-tree/bot-chat-tree-reads'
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
  const placement = placeLinkedWorkspaces(tree.workspaceLinks, rows, (row) =>
    hostOf(row) === hostId &&
    !row.isArchived &&
    !row.isMainWorktree &&
    !row.parentWorktreeId &&
    !row.workspaceLineage &&
    !row.crossStoreParent &&
    (!row.botOwner || row.botOwner.released) &&
    !isWorktreeRetiredByRemoval(row)
      ? { id: row.worktreeId, hostId, instanceId: row.worktreeInstanceId }
      : undefined
  )
  return {
    tree,
    workspaceLinksByHost: placement.workspaceLinksByHost,
    linkedRoots: placement.roots.map((row) => asHostWorktree(row, hostId)),
    linkedChats: placement.linkedChats
  }
}

export function hostBotChatItems(args: {
  tree: HostBotChatTree
  ownChats?: readonly BotRowLineChat[]
  linkedChats?: ReadonlySet<string>
  workspaceLinksByHost?: ReadonlyMap<string, BotChatWorkspaceLink>
  /** The bot's shown workers in the list's order, placed (host pills, dimming). */
  branches: readonly HostBotWorkerBranch[]
  /** The bot's home row, which its chat and paging rows are drawn over. */
  home: WorkspaceListItem
  homeIdentity: string
  hostKey: string
  botHostId?: ExecutionHostId
  botId: string
  folds: Readonly<Record<string, BotChatFold>>
  steps: Readonly<Record<string, number>>
  dimmed: boolean
  /** The reader's own live workers; one whose chat is not listed shows under Home Chat. */
  lineLive?: BotLineLive
}): WorkspaceListItem[] {
  const { tree, home, hostKey, botId } = args
  const ownTree = botOwnChatTree(tree)
  const dim = args.dimmed ? { dimmed: true as const } : {}
  const keyOf = (chatId: string) => botChatFoldKey(hostKey, botId, chatId)
  const view = buildBotSidebarTree({
    chats: ownTree.chats,
    listedChats: botSidebarListedChats(ownTree.chats, args.ownChats, args.linkedChats),
    workspaces: args.branches,
    workspaceChats: ownTree.workspaceChats,
    workspaceChatsByHost: ownTree.workspaceChatsByHost,
    botHostId: args.botHostId,
    linkedChats: args.linkedChats,
    workspaceLinksByHost: args.workspaceLinksByHost,
    foldOf: (chatId) => args.folds[keyOf(chatId)],
    stepsOf: (chatId) => args.steps[keyOf(chatId)] ?? 0,
    activeLine: args.branches.find((branch) => branch.lines.some((line) => line.row.isActive)),
    lineLive: args.lineLive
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
  for (const chatView of view.chats) {
    const { chat } = chatView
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
  return items
}
