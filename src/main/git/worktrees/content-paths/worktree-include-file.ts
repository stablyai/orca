import { lstat, readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { decodeTextWithByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { findWorktreeIncludePatternPaths } from './worktree-include-patterns'

/** Cross-tool convention for copying selected gitignored paths into new worktrees (#7549). */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude'

const WORKTREE_INCLUDE_MAX_FILE_BYTES = 256 * 1024
const WORKTREE_INCLUDE_MAX_ENTRIES = 1000
const WORKTREE_INCLUDE_MAX_PATTERN_MATCHES = 10_000
// Bound stat fan-out without serializing independent paths.
const WORKTREE_INCLUDE_PATH_STAT_CONCURRENCY = 8

function isPattern(line: string): boolean {
  return line.startsWith('!') || line.includes('*') || line.includes('?')
}

/** Literal lines are anchored to the repo root; pattern lines keep .gitignore syntax and order. */
export function parseWorktreeIncludeFile(content: string): {
  literals: string[]
  patterns: string[]
} {
  const literals = new Set<string>()
  const patterns: string[] = []
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    if (isPattern(line)) {
      patterns.push(line.replace(/^(!?)\.\//, '$1/'))
      continue
    }
    const normalized = line.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    if (normalized) {
      literals.add(normalized)
    }
  }
  return { literals: [...literals], patterns }
}

function isSafeIncludePath(relativePath: string): boolean {
  if (!relativePath || isAbsolute(relativePath)) {
    return false
  }
  const segments = relativePath.split('/')
  return !segments.includes('..') && !segments.includes('') && segments[0] !== '.git'
}

async function readWorktreeIncludeFile(repoPath: string): Promise<string | null> {
  const includePath = join(repoPath, WORKTREE_INCLUDE_FILE)
  try {
    const stats = await lstat(includePath)
    if (!stats.isFile() || stats.size > WORKTREE_INCLUDE_MAX_FILE_BYTES) {
      return null
    }
    // Why: Windows PowerShell 5.1 `>` and Out-File write UTF-16 with a BOM.
    return decodeTextWithByteOrderMark(await readFile(includePath)) ?? null
  } catch {
    return null
  }
}

async function resolveLiterals(
  repoPath: string,
  literals: string[],
  options: GitRuntimeOptions
): Promise<string[]> {
  const candidates: string[] = []
  for (const entry of literals) {
    if (candidates.length >= WORKTREE_INCLUDE_MAX_ENTRIES) {
      console.warn(
        `[worktree-include] ${WORKTREE_INCLUDE_FILE} lists more than ${WORKTREE_INCLUDE_MAX_ENTRIES} entries; ignoring the rest`
      )
      break
    }
    if (!isSafeIncludePath(entry)) {
      console.warn(`[worktree-include] Skipping unsafe ${WORKTREE_INCLUDE_FILE} path "${entry}"`)
      continue
    }
    candidates.push(entry)
  }
  if (candidates.length === 0) {
    return []
  }

  const existence = await mapWithConcurrency(
    candidates,
    WORKTREE_INCLUDE_PATH_STAT_CONCURRENCY,
    async (relativePath) => {
      try {
        await lstat(join(repoPath, relativePath))
        return relativePath
      } catch {
        return null
      }
    }
  )
  const existing = existence.filter((relativePath): relativePath is string => relativePath !== null)
  if (existing.length === 0) {
    return []
  }

  // Copying unignored paths would introduce spurious worktree diffs.
  const ignored = new Set(await checkIgnoredPaths(repoPath, existing, options))
  return existing.filter((relativePath) => ignored.has(relativePath)).sort()
}

async function resolvePatterns(
  repoPath: string,
  patterns: string[],
  options: GitRuntimeOptions
): Promise<string[]> {
  if (!patterns.some((pattern) => !pattern.startsWith('!'))) {
    return []
  }
  try {
    const matches = await findWorktreeIncludePatternPaths(repoPath, patterns, options)
    const copyable = matches
      // The copier trims names, which would point it at a different file.
      .filter((path) => isSafeIncludePath(path) && path === path.trim())
      .sort()
    if (copyable.length > WORKTREE_INCLUDE_MAX_PATTERN_MATCHES) {
      console.warn(
        `[worktree-include] ${WORKTREE_INCLUDE_FILE} patterns match ${copyable.length} paths; copying the first ${WORKTREE_INCLUDE_MAX_PATTERN_MATCHES}`
      )
    }
    return copyable.slice(0, WORKTREE_INCLUDE_MAX_PATTERN_MATCHES)
  } catch (error) {
    // A bad pattern must not cost the user their literal entries.
    console.warn(`[worktree-include] Failed to match ${WORKTREE_INCLUDE_FILE} patterns:`, error)
    return []
  }
}

/** The copier skips a folder that already exists, so one holding a literal entry is listed by its contents. */
async function expandAroundLiterals(
  repoPath: string,
  path: string,
  literals: ReadonlySet<string>
): Promise<string[]> {
  if (literals.has(path)) {
    return []
  }
  if (![...literals].some((literal) => literal.startsWith(`${path}/`))) {
    return [path]
  }
  const children = await readdir(join(repoPath, path))
  const expanded = await Promise.all(
    children.sort().map((name) => expandAroundLiterals(repoPath, `${path}/${name}`, literals))
  )
  return expanded.flat()
}

/** Copy only existing, gitignored paths; failures return [] so inclusion cannot block creation. */
export async function resolveWorktreeIncludePaths(
  repoPath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  try {
    const content = await readWorktreeIncludeFile(repoPath)
    if (content === null) {
      return []
    }

    const { literals, patterns } = parseWorktreeIncludeFile(content)
    const [literalPaths, patternPaths] = await Promise.all([
      resolveLiterals(repoPath, literals, options),
      resolvePatterns(repoPath, patterns, options)
    ])
    // Literal entries go first so a broad pattern cannot use up their copy budget.
    if (literalPaths.length === 0) {
      return patternPaths
    }
    const literalSet = new Set(literalPaths)
    const expanded = await mapWithConcurrency(
      patternPaths,
      WORKTREE_INCLUDE_PATH_STAT_CONCURRENCY,
      (path) => expandAroundLiterals(repoPath, path, literalSet)
    )
    return [...literalPaths, ...expanded.flat()]
  } catch (error) {
    console.warn(`[worktree-include] Failed to resolve ${WORKTREE_INCLUDE_FILE} paths:`, error)
    return []
  }
}
