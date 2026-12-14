import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import {
  rewriteOrcadMigrationPathValue,
  type OrcadMigrationPathRewriter
} from '../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { WorktreeSessionPathRewriter } from './worktree-identity-session-migration'

export function rebaseIfInside(value: string, oldRoot: string, newRoot: string): string {
  return rebasePathInsideRoot(value, oldRoot, newRoot) ?? value
}

export function relocationSessionPaths(
  oldRoot: string,
  newRoot: string
): WorktreeSessionPathRewriter {
  const rewriter: OrcadMigrationPathRewriter = {
    path: (value, form) =>
      form === 'relative' || form === 'url' ? value : rebaseIfInside(value, oldRoot, newRoot)
  }
  return {
    path: (value: string) => rebaseIfInside(value, oldRoot, newRoot),
    editorId: (id: string) => rewriteOrcadMigrationPathValue(id, 'editor-file-id', rewriter),
    ptyId: (id: string) => rewriteOrcadMigrationPathValue(id, 'pty-session-id', rewriter)
  }
}
