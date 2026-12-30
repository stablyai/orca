import {
  parsePtySessionId,
  windowsDriveSeparatorKey
} from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { movedPtyWorkspace } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { PtyProcessInfo } from './process-info'

export function worktreePtyOwnership(worktreeId: string): (session: PtyProcessInfo) => boolean {
  const prefix = `${worktreeId}@@`
  const fullWorktreePath = splitWorktreeId(worktreeId)?.worktreePath
  // Folder instances share a checkout; cwd alone cannot identify the owning instance.
  const cwdFallbackPath =
    splitWorktreeIdForFilesystem(worktreeId)?.worktreePath === fullWorktreePath
      ? fullWorktreePath
      : undefined
  // A teammate's own workspace's terminals run in its Home, so the Home's removal takes them too.
  const runsHere = (filedIn: string | null | undefined) =>
    !!filedIn && physicalWorkspaceOf(filedIn) === worktreeId
  // A terminal minted under the `C:\…` spelling of a re-keyed `C:/…` checkout is still its own.
  const driveSeparatorKey = windowsDriveSeparatorKey(worktreeId)
  return (session) => {
    const movedTo = movedPtyWorkspace(session.id)
    if (movedTo) {
      return runsHere(movedTo)
    }
    if (session.id.startsWith(prefix)) {
      return true
    }
    const mintedFor = parsePtySessionId(session.id).worktreeId
    return (
      (mintedFor !== null && windowsDriveSeparatorKey(mintedFor) === driveSeparatorKey) ||
      runsHere(mintedFor) ||
      runsHere(session.worktreeId) ||
      (cwdFallbackPath !== undefined &&
        session.worktreeId === undefined &&
        typeof session.cwd === 'string' &&
        session.cwd.length > 0 &&
        isPathInsideOrEqual(cwdFallbackPath, session.cwd))
    )
  }
}
