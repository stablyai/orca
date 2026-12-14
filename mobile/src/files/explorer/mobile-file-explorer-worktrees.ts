import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'

/** A worktree the Files tab offers for a bot: its folder workspace, and every worktree its chats' workers ran in. */
export type MobileExplorerWorktree = {
  /** A stable stand-in for the id, safe to remember where the page can read it. */
  id: string
  worktreeId: string
  /** The workspace's own name (display name, branch or folder); the row's label for home is translation instead. */
  name: string
  branch?: string
  /** Where the workspace lives on the host; the row's subtitle, so the directory is visible. */
  path?: string
  home?: true
  /** The host can't say how this workspace is doing, or the live list hasn't arrived yet. */
  unreachable?: true
}

/** The host's live workspace row, reduced to the fields the switcher names, orders and proves with. */
export type LiveExplorerWorktree = {
  /** The host's workspace id (`repo::path`), also the handle `files.readDir` accepts. */
  id: string
  path: string
  displayName: string
  branch?: string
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

/** The checkout path a worktree handle names: `repo::/path` and `id:<uuid>::/path` name the path
 *  after the first `::`; a bare path is itself; a folder workspace names no path. */
function pathPartOfHandle(handle: string): string | null {
  if (handle.startsWith('folder:')) {
    return null
  }
  const marker = handle.indexOf('::')
  if (marker !== -1) {
    const path = handle.slice(marker + 2)
    return path.length > 0 ? path : null
  }
  return handle
}

/** Whether two worktree handles name the same workspace, across the forms the host uses
 *  (`repo::/path`, `id:<uuid>::/path`, bare paths). Folder handles only match themselves. */
export function worktreeHandlesMatch(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const pathA = pathPartOfHandle(a)
  const pathB = pathPartOfHandle(b)
  return pathA !== null && pathB !== null && pathA === pathB
}

/** The host's workspace row, reduced for the switcher: branch shown short, names trimmed. */
export function liveExplorerWorktree(worktree: {
  id: string
  path: string
  displayName?: string | null
  branch?: string | null
}): LiveExplorerWorktree {
  return {
    id: worktree.id,
    path: worktree.path,
    displayName: (worktree.displayName ?? '').trim(),
    branch: worktree.branch?.replace(/^refs\/heads\//, '').trim() || undefined
  }
}

/** The row's name, the desktop's own order: the workspace's display name, else its branch, else
 *  its folder. The chat work's title only fills in when the workspace itself names nothing. */
function worktreeRowName(
  live: Pick<LiveExplorerWorktree, 'displayName' | 'branch' | 'path'>,
  workerTitle?: string
): string {
  if (live.displayName.length > 0) {
    return live.displayName
  }
  if (live.branch && live.branch.length > 0) {
    return live.branch
  }
  const folder = folderNameOf(live.path)
  if (folder.length > 0) {
    return folder
  }
  const title = (workerTitle ?? '').trim()
  return title.length > 0 ? title : live.path
}

/** An automation run's workspace, as the chat's own row: proven and named against the host's live
 *  list when it has answered, the chat's title only as the naming fallback. */
function collectRunWorktree(
  runHandle: string,
  runTitle: string,
  byId: Map<string, MobileExplorerWorktree>,
  folderHandle: string | undefined,
  liveRows: readonly LiveExplorerWorktree[] | undefined
): void {
  const key =
    folderHandle && worktreeHandlesMatch(runHandle, folderHandle) ? folderHandle : runHandle
  if (byId.has(key)) {
    return
  }
  const liveRow = liveRows?.find((entry) => worktreeHandlesMatch(entry.id, runHandle))
  if (!liveRow && liveRows) {
    // The catalog is in and the run's workspace is gone; the run's own row says nothing more.
    return
  }
  if (liveRow) {
    byId.set(key, {
      id: worktreeRememberId(liveRow.id),
      worktreeId: liveRow.id,
      name: worktreeRowName(liveRow, runTitle),
      branch: liveRow.branch,
      path: liveRow.path
    })
    return
  }
  const title = runTitle.trim()
  byId.set(key, {
    id: worktreeRememberId(runHandle),
    worktreeId: runHandle,
    name: title.length > 0 ? title : folderNameOf(runHandle)
  })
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
 *  its chats' workers ran in (first-seen order). The host's live list, when it has answered, only
 *  proves and names those rows: a worker's workspace the host no longer holds leaves (an
 *  out-of-contact worker's row stays, dimmed), and a listed row takes the workspace's own name and
 *  directory. The live list never adds rows the bot's chats don't mention. */
export function collectBotExplorerWorktrees(args: {
  chats: readonly BotChatTreeChat[]
  /** The bot's folder workspace id, bare or `folder:`-prefixed; always offered first. */
  folderWorkspaceId?: string
  /** The session's own worktree, kept in the list even when no chat's worker names it. */
  fallbackWorktreeId?: string
  /** The host's live workspaces, when it has answered; absent while loading or unreachable. */
  live?: readonly LiveExplorerWorktree[]
}): MobileExplorerWorktree[] {
  const byId = new Map<string, MobileExplorerWorktree>()
  const folderHandle = args.folderWorkspaceId
    ? folderWorkspaceHandle(args.folderWorkspaceId)
    : undefined
  if (folderHandle) {
    byId.set(folderHandle, {
      id: HOME_WORKTREE_ID,
      worktreeId: folderHandle,
      name: '',
      home: true
    })
  }
  const liveRows = args.live
    ? args.live.filter((entry) => !folderHandle || !worktreeHandlesMatch(entry.id, folderHandle))
    : undefined
  const liveFor = (handle: string): LiveExplorerWorktree | undefined =>
    liveRows?.find((entry) => worktreeHandlesMatch(entry.id, handle))
  for (const chat of args.chats) {
    // An automation run chats from its own workspace; its row names no worker.
    if (chat.run?.worktreeId) {
      collectRunWorktree(chat.run.worktreeId, chat.title, byId, folderHandle, liveRows)
    }
    for (const worker of [...(chat.running ?? []), ...(chat.finished ?? [])]) {
      if (!worker.worktreeId) {
        continue
      }
      // A worker on another paired computer's host carries hostId; this host's catalog says
      // nothing about its workspace, so its row keeps the chat's own word.
      const remote = Boolean(worker.hostId)
      const liveRow = remote ? undefined : liveFor(worker.worktreeId)
      const key = liveRow?.id ?? worker.worktreeId
      if (byId.has(key)) {
        continue
      }
      if (!liveRow && !remote && worker.state !== 'unreachable' && liveRows) {
        // The host's catalog is in and doesn't hold this workspace: it is gone, leave it out.
        continue
      }
      if (liveRow) {
        byId.set(key, {
          id: worktreeRememberId(liveRow.id),
          worktreeId: liveRow.id,
          name: worktreeRowName(liveRow, worker.title),
          branch: liveRow.branch ?? worker.branch,
          path: liveRow.path,
          // Catalog membership proves the checkout exists, not that the worker is reachable:
          // a terminal census failure leaves the worker `unreachable` and the row must say so.
          unreachable: worker.state === 'unreachable' || undefined
        })
      } else {
        const worktree = workerWorktree(worker)
        if (worktree) {
          byId.set(key, worktree)
        }
      }
    }
  }
  if (args.fallbackWorktreeId && !byId.has(args.fallbackWorktreeId)) {
    const liveRow = liveFor(args.fallbackWorktreeId)
    if (liveRow) {
      // A worker's row already speaks for this workspace under its qualified id: leave it be.
      // Overwriting it would drop the worker's unreachable state and re-enable a dead row.
      if (!byId.has(liveRow.id)) {
        byId.set(liveRow.id, {
          id: worktreeRememberId(liveRow.id),
          worktreeId: liveRow.id,
          name: worktreeRowName(liveRow),
          branch: liveRow.branch,
          path: liveRow.path
        })
      }
    } else if (!liveRows) {
      // No catalog to prove the session's workspace against: keep it, as before.
      byId.set(args.fallbackWorktreeId, {
        id: worktreeRememberId(args.fallbackWorktreeId),
        worktreeId: args.fallbackWorktreeId,
        name: folderNameOf(args.fallbackWorktreeId)
      })
    }
    // A catalog in and no live row: the session's workspace is gone, and resolveSelectedWorktree
    // then falls back to the first row (home, when the bot has one).
  }
  return [...byId.values()]
}

/** The worktree the Files tab roots at: the remembered pick when the list still holds it, else the
 *  session's own worktree when the list holds it, else the first row (home, when the bot has one).
 *  Returns the worktree id, not the remembered stand-in. */
export function resolveSelectedWorktree(
  rememberedId: string | undefined,
  worktrees: readonly MobileExplorerWorktree[],
  sessionWorktreeId: string
): string {
  const remembered =
    rememberedId !== undefined ? worktrees.find((wt) => wt.id === rememberedId) : undefined
  if (remembered) {
    return remembered.worktreeId
  }
  const session = worktrees.find((wt) => worktreeHandlesMatch(wt.worktreeId, sessionWorktreeId))
  if (session) {
    return session.worktreeId
  }
  return worktrees[0]?.worktreeId ?? sessionWorktreeId
}
