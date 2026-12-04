import { parsePtySessionId } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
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
  return (session) =>
    session.id.startsWith(prefix) ||
    runsHere(parsePtySessionId(session.id).worktreeId) ||
    runsHere(session.worktreeId) ||
    (cwdFallbackPath !== undefined &&
      session.worktreeId === undefined &&
      typeof session.cwd === 'string' &&
      session.cwd.length > 0 &&
      isPathInsideOrEqual(cwdFallbackPath, session.cwd))
}
