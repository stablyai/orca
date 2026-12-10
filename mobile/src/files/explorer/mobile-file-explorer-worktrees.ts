import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'

/** A worktree the Files tab offers for a bot: its folder workspace, and every worktree its chats' workers ran in. */
export type MobileExplorerWorktree = {
  /** A stable stand-in for the id, safe to remember where the page can read it. */
  id: string
  worktreeId: string
  /** The folder's name; the row's label for home comes from translation instead. */
  name: string
  branch?: string
  home?: true
  /** The chat tree says the host can't say how this workspace is doing. */
  unreachable?: true
}

/** The remembered pick's id for the bot's folder workspace, never changing across reads. */
export const HOME_WORKTREE_ID = 'home'

/** Below this many worktrees the pick sheet shows no search field. */
export const WORKTREE_SEARCH_FROM = 6

/** A stable, non-reversible stand-in for a worktree id: the remembered pick stores this, never the
 *  path itself, because the web shell's page storage is readable by embedded pages. */
export function worktreeRememberId(worktreeId: string): string {
  let a = 5381
  let b = 52711
  for (let i = 0; i < worktreeId.length; i++) {
    const c = worktreeId.charCodeAt(i)
    a = ((a * 33) ^ c) >>> 0
    b = ((b * 31) ^ c) >>> 0
  }
  return `wt${a.toString(36)}${b.toString(36)}`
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
    id: worktreeRememberId(worker.worktreeId),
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
    byId.set(worktreeId, {
      id: HOME_WORKTREE_ID,
      worktreeId,
      name: '',
      home: true
    })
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
      id: worktreeRememberId(args.fallbackWorktreeId),
      worktreeId: args.fallbackWorktreeId,
      name: folderNameOf(args.fallbackWorktreeId)
    })
  }
  return [...byId.values()]
}

/** The worktree the Files tab roots at: the remembered pick when the list still holds it, else the
 *  session's own worktree. Returns the worktree id, not the remembered stand-in. */
export function resolveSelectedWorktree(
  rememberedId: string | undefined,
  worktrees: readonly MobileExplorerWorktree[],
  sessionWorktreeId: string
): string {
  const remembered =
    rememberedId !== undefined ? worktrees.find((wt) => wt.id === rememberedId) : undefined
  return remembered ? remembered.worktreeId : sessionWorktreeId
}
