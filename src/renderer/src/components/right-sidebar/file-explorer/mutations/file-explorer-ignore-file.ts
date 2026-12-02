import type { TreeNode } from '../tree/file-explorer-types'

type IgnorePatternNode = Pick<TreeNode, 'relativePath' | 'isDirectory'>

export type IgnoreFileEntry = {
  /** Lives at the repo root; also the menu label. */
  fileName: string
  pattern: (node: IgnorePatternNode) => string
  /** Git decorations change once git stops tracking the path. */
  refreshGitStatus?: true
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
  { fileName: '.gitignore', pattern: gitStyleIgnorePattern, refreshGitStatus: true },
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
