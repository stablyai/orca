import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'

/** A worktree the Files tab offers for a bot: its folder workspace, and every worktree its chats' workers ran in. */
export type MobileExplorerWorktree = {
  worktreeId: string
  /** What the row calls it: the work's title, the folder's name, or "home" for the bot's folder workspace. */
  name: string
  branch?: string
  home?: true
  /** The chat tree says the host can't say how this workspace is doing. */
  unreachable?: true
}

/** The worktree handle a bot's folder workspace answers to, in the form the session already carries. */
export function folderWorkspaceHandle(folderWorkspaceId: string): string {
  return folderWorkspaceId.startsWith('folder:') ? folderWorkspaceId : `folder:${folderWorkspaceId}`
}

/** A worktree id is a path whose folder is the sidebar's name for it. */
function folderNameOf(worktreeId: string): string {
  const normalized = worktreeId.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.slice(normalized.lastIndexOf('/') + 1) || normalized
}

function workerWorktree(worker: BotChatTreeWorker): MobileExplorerWorktree | null {
  if (!worker.worktreeId) {
    return null
  }
  // The work's title names the row; a bare id's folder only when the title is empty.
  const title = worker.title.trim()
  return {
    worktreeId: worker.worktreeId,
    name: title.length > 0 ? title : folderNameOf(worker.worktreeId),
    branch: worker.branch,
    unreachable: worker.state === 'unreachable' || undefined
  }
}

/** Every worktree the Files tab offers for this bot: its folder workspace first, then each worktree
 *  its chats' workers ran in, deduplicated by id (the first title and branch win). Order: home,
 *  then first-seen. */
export function collectBotExplorerWorktrees(args: {
  chats: readonly BotChatTreeChat[]
  /** The bot's folder workspace id, bare or `folder:`-prefixed; always offered first. */
  folderWorkspaceId?: string
  /** The session's own worktree, kept in the list even when no chat's worker names it. */
  fallbackWorktreeId?: string
}): MobileExplorerWorktree[] {
  const byId = new Map<string, MobileExplorerWorktree>()
  if (args.folderWorkspaceId) {
    const worktreeId = folderWorkspaceHandle(args.folderWorkspaceId)
    byId.set(worktreeId, { worktreeId, name: 'home', home: true })
  }
  for (const chat of args.chats) {
    for (const worker of [...(chat.running ?? []), ...(chat.finished ?? [])]) {
      const worktree = workerWorktree(worker)
      if (worktree && !byId.has(worktree.worktreeId)) {
        byId.set(worktree.worktreeId, worktree)
      }
    }
  }
  if (args.fallbackWorktreeId && !byId.has(args.fallbackWorktreeId)) {
    byId.set(args.fallbackWorktreeId, {
      worktreeId: args.fallbackWorktreeId,
      name: folderNameOf(args.fallbackWorktreeId)
    })
  }
  return [...byId.values()]
}
