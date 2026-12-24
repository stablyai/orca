import { lstat, readFile } from 'node:fs/promises'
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

type ReportSkip = (path: string, reason: string) => void

async function resolveLiterals(
  repoPath: string,
  literals: string[],
  options: GitRuntimeOptions,
  reportSkip?: ReportSkip
): Promise<string[]> {
  const candidates: string[] = []
  for (const entry of literals) {
    if (candidates.length >= WORKTREE_INCLUDE_MAX_ENTRIES) {
      console.warn(
        `[worktree-include] ${WORKTREE_INCLUDE_FILE} lists more than ${WORKTREE_INCLUDE_MAX_ENTRIES} entries; ignoring the rest`
      )
      reportSkip?.(WORKTREE_INCLUDE_FILE, 'entry limit reached')
      break
    }
    if (!isSafeIncludePath(entry)) {
      reportSkip?.(entry, 'not a safe relative path')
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
  for (const [index, path] of existence.entries()) {
    if (path === null) {
      reportSkip?.(candidates[index], 'missing or unreadable in the primary checkout')
    }
  }
  if (existing.length === 0) {
    return []
  }

  // Copying unignored paths would introduce spurious worktree diffs.
  const ignored = new Set(await checkIgnoredPaths(repoPath, existing, options))
  return existing
    .filter((relativePath) => {
      if (ignored.has(relativePath)) {
        return true
      }
      reportSkip?.(relativePath, 'not gitignored')
      return false
    })
    .sort()
}

async function resolvePatterns(
  repoPath: string,
  patterns: string[],
  literalPaths: string[],
  options: GitRuntimeOptions,
  reportSkip?: ReportSkip
): Promise<string[]> {
  if (!patterns.some((pattern) => !pattern.startsWith('!'))) {
    return []
  }
  try {
    const matches = await findWorktreeIncludePatternPaths(repoPath, patterns, literalPaths, options)
    const copyable = matches
      // The copier trims names, which would point it at a different file.
      .filter((path) => isSafeIncludePath(path) && path === path.trim())
      .sort()
    if (copyable.length > WORKTREE_INCLUDE_MAX_PATTERN_MATCHES) {
      reportSkip?.(WORKTREE_INCLUDE_FILE, 'pattern match limit reached')
      console.warn(
        `[worktree-include] ${WORKTREE_INCLUDE_FILE} patterns match ${copyable.length} paths; copying the first ${WORKTREE_INCLUDE_MAX_PATTERN_MATCHES}`
      )
    }
    return copyable.slice(0, WORKTREE_INCLUDE_MAX_PATTERN_MATCHES)
  } catch (error) {
    reportSkip?.(WORKTREE_INCLUDE_FILE, 'could not resolve patterns')
    // A bad pattern must not cost the user their literal entries.
    console.warn(`[worktree-include] Failed to match ${WORKTREE_INCLUDE_FILE} patterns:`, error)
    return []
  }
}

/** Copy only existing, gitignored paths; failures return [] so inclusion cannot block creation. */
export async function resolveWorktreeIncludePaths(
  repoPath: string,
  options: GitRuntimeOptions = {},
  reportSkip?: ReportSkip
): Promise<string[]> {
  try {
    const content = await readWorktreeIncludeFile(repoPath)
    if (content === null) {
      return []
    }

    const { literals, patterns } = parseWorktreeIncludeFile(content)
    const literalPaths = await resolveLiterals(repoPath, literals, options, reportSkip)
    const patternPaths = await resolvePatterns(
      repoPath,
      patterns,
      literalPaths,
      options,
      reportSkip
    )
    // Literal entries go first so a broad pattern cannot use up their copy budget.
    return [...literalPaths, ...patternPaths]
  } catch (error) {
    console.warn(`[worktree-include] Failed to resolve ${WORKTREE_INCLUDE_FILE} paths:`, error)
    return []
  }
}
