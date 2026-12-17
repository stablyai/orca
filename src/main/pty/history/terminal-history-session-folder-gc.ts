// Daemon session folders record no owner in meta.json; their name is the session id, which embeds the worktree id.

import { parsePtySessionId } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR, splitWorktreeId } from '../../../shared/worktree/id'
import { isTerminalHistorySessionDirRecoveryProtectedAsync } from '../../daemon/history/storage/terminal-history-recovery-quarantine'
import {
  createLocalWorktreeGoneProbe,
  isProbeableLocalPath,
  type LocalWorktreeGoneProbe
} from '../../filesystem/known-sibling-mount-proof'

export type SessionFolderGcOwners = {
  /** Repos only this machine hosts; only their worktrees can be proven gone by a local stat. */
  localRepoPaths: ReadonlyMap<string, string>
  /** Every daemon session still running, whatever its worktree. */
  liveSessionIds: ReadonlySet<string> | (() => Promise<ReadonlySet<string> | null>)
  /** The candidates' session ids that a saved session on any host still references. */
  referencedSessionIds: (
    candidates: readonly { sessionId: string; worktreeId: string }[]
  ) => ReadonlySet<string>
}

export type SessionFolderGcScan = SessionFolderGcOwners & {
  inventory?: Promise<ReadonlySet<string> | null>
  liveWorktreeIds: ReadonlySet<string>
  goneByWorktreeId: Map<string, Promise<boolean>>
  /** Built on first use; caches each parent folder's mount proof for the whole scan. */
  isWorktreeGone?: LocalWorktreeGoneProbe
  candidates: { root: string; entryPath: string; sessionId: string; worktreeId: string }[]
}

/** Null for folders whose name does not prove a git worktree owner. */
export function sessionFolderOwner(name: string): { sessionId: string; worktreeId: string } | null {
  let sessionId: string
  try {
    sessionId = decodeURIComponent(name)
  } catch {
    return null
  }
  const { worktreeId } = parsePtySessionId(sessionId)
  if (!worktreeId || parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return null
  }
  return { sessionId, worktreeId }
}

/** Prune only a stopped session of a forgotten worktree whose folder is gone from a reachable volume. */
export async function isSessionFolderOfGoneWorktree(
  entryPath: string,
  owner: { sessionId: string; worktreeId: string },
  scan: SessionFolderGcScan
): Promise<boolean> {
  if (scan.liveWorktreeIds.has(owner.worktreeId)) {
    return false
  }
  // A deferred Windows daemon needs a full pipe scan. Only request it for a possible orphan.
  const live =
    typeof scan.liveSessionIds === 'function'
      ? await (scan.inventory ??= scan.liveSessionIds())
      : scan.liveSessionIds
  if (
    !live ||
    live.has(owner.sessionId) ||
    (await isTerminalHistorySessionDirRecoveryProtectedAsync(entryPath))
  ) {
    return false
  }
  let gone = scan.goneByWorktreeId.get(owner.worktreeId)
  if (!gone) {
    scan.isWorktreeGone ??= createScanGoneProbe(scan)
    gone = isLocalWorktreeGone(owner.worktreeId, scan, scan.isWorktreeGone)
    scan.goneByWorktreeId.set(owner.worktreeId, gone)
  }
  return gone
}

/** A recheck just before deletion, in case a volume detached during the scan. */
export function createStillGoneCheck(
  scan: SessionFolderGcScan
): (worktreeId: string) => Promise<boolean> {
  const isWorktreeGone = createScanGoneProbe(scan)
  return (worktreeId) => isLocalWorktreeGone(worktreeId, scan, isWorktreeGone)
}

function isLocalWorktreeGone(
  worktreeId: string,
  scan: SessionFolderGcScan,
  isWorktreeGone: LocalWorktreeGoneProbe
): Promise<boolean> {
  const parsed = splitWorktreeId(worktreeId)
  const repoPath = parsed && scan.localRepoPaths.get(parsed.repoId)
  if (!parsed || !repoPath || worktreeId.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)) {
    return Promise.resolve(false)
  }
  return isWorktreeGone(repoPath, parsed.worktreePath)
}

function createScanGoneProbe(scan: SessionFolderGcScan): LocalWorktreeGoneProbe {
  return createLocalWorktreeGoneProbe(() => {
    const known = [...scan.localRepoPaths.values()]
    for (const worktreeId of scan.liveWorktreeIds) {
      const path = splitWorktreeId(worktreeId)?.worktreePath
      if (
        path &&
        isProbeableLocalPath(path) &&
        !path.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
      ) {
        known.push(path)
      }
    }
    return known
  })
}
