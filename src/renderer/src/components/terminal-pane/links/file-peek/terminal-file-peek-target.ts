import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { FileLinkTarget } from '../files/terminal-file-link-target'

/** False when no host can be asked for the file, so a preview never reads this computer instead. */
export function canPeekTerminalFileTarget(target: FileLinkTarget): boolean {
  const context = target.fileContext
  return (
    context.sourceHostResolved &&
    // Why: main refuses client-side reads for an SSH owner; a served SSH host is an environment.
    (context.target.kind === 'local'
      ? !context.connectionId
      : Boolean(context.worktreeId) &&
        getRelativePathInsideWorktree(context.worktreePath, target.absolutePath) !== null)
  )
}

/** The user clicked this path; only this computer's own files take declared access. */
export function terminalFilePeekAccess(context: TerminalFileContext): LocalFileAccess | undefined {
  return context.target.kind === 'local' && !context.connectionId
    ? userNamedFileAccess()
    : undefined
}
