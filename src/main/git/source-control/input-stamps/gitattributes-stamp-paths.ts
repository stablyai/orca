import * as path from 'node:path'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'
import type { StampedGitConfig } from './stamped-git-config'
import { readHostFilesStamp, type WorktreeDiffStamp } from './worktree-diff-stamp'

/** Git then reads `.gitattributes` from a tree, which no attribute file's stamp covers. */
export function attributesReadFromTree(config: Pick<StampedGitConfig, 'values'> | null): boolean {
  return process.env.GIT_ATTR_SOURCE !== undefined || config?.values.has('attr.tree') === true
}

/** Add every in-tree `.gitattributes` Git consults for a repo-relative path: the root one and each ancestor's. */
export function addGitattributesStampPaths(target: Set<string>, repoPath: string): void {
  target.add('.gitattributes')
  for (let end = repoPath.indexOf('/'); end !== -1; end = repoPath.indexOf('/', end + 1)) {
    target.add(`${repoPath.slice(0, end)}/.gitattributes`)
  }
}

/** Stamp the attribute files that can assign a conversion to `repoPaths`; null where the host cannot stamp them. */
export async function readAttributeFilesStamp(
  worktreePath: string,
  repoPaths: readonly string[],
  attributeFiles: readonly string[],
  options: GitRuntimeOptions
): Promise<WorktreeDiffStamp | null> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostWorktreePath) {
    return null
  }
  const gitattributesPaths = new Set<string>()
  // Windows callers pass backslash-separated paths; the ancestor walk splits on '/'.
  for (const repoPath of repoPaths) {
    addGitattributesStampPaths(gitattributesPaths, gitReportedPath(repoPath, worktreePath, options))
  }
  return readHostFilesStamp([
    ...[...gitattributesPaths].map((repoPath) => path.join(hostWorktreePath, repoPath)),
    ...attributeFiles
  ])
}
