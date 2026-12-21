import { posix, win32 } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  rebasePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import {
  rewriteOrcadMigrationPathValue,
  type OrcadMigrationPathRewriter
} from '../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { WorktreeSessionPathRewriter } from './worktree-identity-session-migration'

export function rebaseIfInside(value: string, oldRoot: string, newRoot: string): string {
  const paths = isWindowsAbsolutePathLike(oldRoot) ? win32 : posix
  if (!paths.isAbsolute(value)) {
    return value
  }
  return (
    rebasePathInsideRoot(
      paths.normalize(value),
      paths.normalize(oldRoot),
      paths.normalize(newRoot)
    ) ?? value
  )
}

export function relocationSessionPaths(
  oldRoot: string,
  newRoot: string,
  physicalRoot = oldRoot
): WorktreeSessionPathRewriter {
  const path = (value: string): string => {
    const rebased = rebaseIfInside(value, oldRoot, newRoot)
    return rebased === value && physicalRoot !== oldRoot
      ? rebaseIfInside(value, physicalRoot, newRoot)
      : rebased
  }
  const rewriter: OrcadMigrationPathRewriter = {
    path: (value, form) => (form === 'relative' || form === 'url' ? value : path(value))
  }
  return {
    path,
    editorId: (id: string) => rewriteOrcadMigrationPathValue(id, 'editor-file-id', rewriter),
    ptyId: (id: string) => rewriteOrcadMigrationPathValue(id, 'pty-session-id', rewriter)
  }
}
