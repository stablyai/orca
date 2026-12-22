import { getRelativePathInsideRoot } from '@/lib/path'
import type { TreeNode } from '../tree/file-explorer-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'

type IgnorePatternNode = Pick<TreeNode, 'relativePath' | 'isDirectory'>

export type IgnoreFileEntry = {
  /** Lives at the workspace root; also the menu label. */
  fileName: string
  /** Null when the name cannot be written as one ignore line. */
  pattern: (node: IgnorePatternNode) => string | null
  /** Lives at the root of the Git checkout holding the path instead, and changes its status. */
  gitCheckout?: true
}

/** Root-relative and anchored, forward slashes, folders end with `/`; glob characters match literally. */
export function gitStyleIgnorePattern(node: IgnorePatternNode): string | null {
  // Why: a line break would split the name into extra rules.
  if (/[\r\n]/.test(node.relativePath)) {
    return null
  }
  const relativePath = node.relativePath
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    // Why: `src/[id]` would otherwise be a character class.
    .replace(/[*?[]/g, '\\$&')
  // Why: without a slash before the end, `dist/` also matches every nested `dist`; the `/` also keeps a leading `#`/`!` literal.
  const anchored = relativePath.includes('/') ? relativePath : `/${relativePath}`
  return node.isDirectory ? `${anchored}/` : anchored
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
    // `dist`, `dist/`, `/dist` and `/dist/` all already ignore the root `dist` folder.
    const unanchored = pattern.replace(/^\//, '')
    const forms = [unanchored, `/${unanchored}`]
    const covering = pattern.endsWith('/')
      ? forms.flatMap((form) => [form, form.slice(0, -1)])
      : forms
    if (covering.some((line) => lines.has(line)) || added.includes(pattern)) {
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

/** The innermost Git checkout strictly containing `path`, with the path relative to it; null outside every checkout. */
export function findIgnoreGitRoot(
  path: string,
  gitRoots: readonly string[]
): { root: string; relativePath: string } | null {
  let found: { root: string; relativePath: string } | null = null
  for (const root of gitRoots) {
    const relativePath = getRelativePathInsideRoot(path, root)
    if (relativePath && (!found || relativePath.length < found.relativePath.length)) {
      found = { root, relativePath }
    }
  }
  return found
}
