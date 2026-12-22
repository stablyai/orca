import type { TreeNode } from '../tree/file-explorer-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'

type IgnorePatternNode = Pick<TreeNode, 'relativePath' | 'isDirectory'>

export type IgnoreFileEntry = {
  /** Lives at the workspace root; also the menu label. */
  fileName: string
  pattern: (node: IgnorePatternNode) => string
  /** Lives at the root of the Git checkout holding the path instead, and changes its status. */
  gitCheckout?: true
}

/** Worktree-relative, forward slashes, folders end with `/`; glob characters match literally. */
export function gitStyleIgnorePattern(node: IgnorePatternNode): string {
  const relativePath = node.relativePath
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    // Why: `src/[id]` would otherwise be a character class, and a leading `#`/`!` a comment or negation.
    .replace(/[*?[]/g, '\\$&')
    .replace(/^[#!]/, '\\$&')
  return node.isDirectory ? `${relativePath}/` : relativePath
}

export const IGNORE_FILE_ENTRIES: readonly IgnoreFileEntry[] = [
  { fileName: '.gitignore', pattern: gitStyleIgnorePattern, gitCheckout: true },
  { fileName: '.dockerignore', pattern: gitStyleIgnorePattern },
  { fileName: '.prettierignore', pattern: gitStyleIgnorePattern }
]

/** Appends the patterns not yet listed, each on its own line; `added` is empty when every one was already there. */
export function appendIgnorePatterns(
  content: string,
  patterns: readonly string[]
): { content: string; added: string[] } {
  // Why trimEnd: leading spaces are part of a pattern, trailing ones are not.
  const lines = new Set<string>()
  for (const line of content.split(/\r?\n/).map((rawLine) => rawLine.trimEnd())) {
    // A later `!pattern` re-includes the path, so the earlier rule no longer counts as listed.
    if (line.startsWith('!')) {
      lines.delete(line.slice(1))
    } else {
      lines.add(line)
    }
  }
  const added: string[] = []
  for (const pattern of patterns) {
    // A bare folder name already ignores the folder, so `dist` covers `dist/`.
    const folderWithoutSlash = pattern.endsWith('/') ? pattern.slice(0, -1) : null
    if (
      lines.has(pattern) ||
      (folderWithoutSlash !== null && lines.has(folderWithoutSlash)) ||
      added.includes(pattern)
    ) {
      continue
    }
    added.push(pattern)
  }
  if (added.length === 0) {
    return { content, added }
  }
  const separator = content.length === 0 || content.endsWith('\n') ? '' : '\n'
  return { content: `${content}${separator}${added.join('\n')}\n`, added }
}

/** The workspace's Git checkouts, its own first; a multi-repo task folder root is not one. */
export function ignoreFileGitRoots(
  worktree:
    | {
        path: string
        taskFolderMembers?: readonly Pick<TaskFolderMemberCheckout, 'kind' | 'checkoutPath'>[]
      }
    | null
    | undefined,
  repo: Pick<Repo, 'kind'> | null | undefined
): string[] {
  if (!worktree || !repo) {
    return []
  }
  const members = (worktree.taskFolderMembers ?? [])
    .filter((member) => member.kind === 'git')
    .map((member) => member.checkoutPath)
  return isFolderRepo(repo) ? members : [worktree.path, ...members]
}

const slashPath = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')

/** The innermost Git checkout strictly containing `path`, with the path relative to it; null outside every checkout. */
export function findIgnoreGitRoot(
  path: string,
  gitRoots: readonly string[]
): { root: string; relativePath: string } | null {
  const target = slashPath(path)
  let found: { root: string; relativePath: string } | null = null
  for (const root of gitRoots) {
    const prefix = `${slashPath(root)}/`
    if (target.startsWith(prefix) && (!found || prefix.length > slashPath(found.root).length + 1)) {
      found = { root, relativePath: target.slice(prefix.length) }
    }
  }
  return found
}
