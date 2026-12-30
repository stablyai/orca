import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { decodeTextWithByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  expandAroundLinkedWorktrees,
  listWorktreeIncludePatternCandidates,
  patternArgumentsFit,
  withoutLinkedWorktrees
} from './worktree-include-patterns'
import { getSafeRelativePath } from './worktree-symlink-detection'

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
    // One leading slash means the repo root, as in .gitignore; a second one stays and is rejected as unsafe.
    const normalized = line
      .replace(/\\/g, '/')
      .replace(/^\//, '')
      .split('/')
      .filter((segment) => segment !== '.')
      .join('/')
      .replace(/\/+$/, '')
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

function escapeGitignoreGlob(path: string): string {
  return path.replace(/[\\*?[]/g, '\\$&')
}

async function resolveLiterals(
  repoPath: string,
  literals: string[],
  options: GitRuntimeOptions
): Promise<{ paths: string[]; folderPatterns: string[] }> {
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
    return { paths: [], folderPatterns: [] }
  }

  const existence = await mapWithConcurrency<
    string,
    { relativePath: string; isDirectory: boolean } | null
  >(candidates, WORKTREE_INCLUDE_PATH_STAT_CONCURRENCY, async (relativePath) => {
    try {
      const stats = await lstat(join(repoPath, relativePath))
      return { relativePath, isDirectory: stats.isDirectory() }
    } catch {
      return null
    }
  })
  const existing = existence.filter(
    (entry): entry is { relativePath: string; isDirectory: boolean } => entry !== null
  )
  if (existing.length === 0) {
    return { paths: [], folderPatterns: [] }
  }

  // Copying unignored paths would introduce spurious worktree diffs.
  const ignored = new Set(
    await checkIgnoredPaths(
      repoPath,
      existing.map(({ relativePath }) => relativePath),
      options
    )
  )
  const copyable = existing
    .filter(({ relativePath }) => ignored.has(relativePath))
    .map(({ relativePath }) => relativePath)
    .sort()
  // A folder line also covers the ignored files inside a folder Git does not ignore as a whole.
  const folderPatterns = existing
    .filter(({ relativePath, isDirectory }) => isDirectory && !ignored.has(relativePath))
    .map(({ relativePath }) => `/${escapeGitignoreGlob(relativePath)}/**`)
    .sort()
  try {
    return {
      paths: await expandAroundLinkedWorktrees(repoPath, copyable),
      folderPatterns
    }
  } catch (error) {
    // Unreadable worktree records must not cost the user files such as `.env`.
    console.warn('[worktree-include] Failed to look for linked worktrees:', error)
    return { paths: copyable, folderPatterns }
  }
}

type PatternListing = { patterns: string[]; listedPaths: string[] }

async function listPatternMatches(
  repoPath: string,
  { patterns, listedPaths }: PatternListing,
  options: GitRuntimeOptions
): Promise<string[]> {
  if (!patterns.some((pattern) => !pattern.startsWith('!'))) {
    return []
  }
  try {
    return await listWorktreeIncludePatternCandidates(repoPath, patterns, listedPaths, options)
  } catch (error) {
    // A bad pattern must not cost the user their literal entries.
    console.warn(`[worktree-include] Failed to match ${WORKTREE_INCLUDE_FILE} patterns:`, error)
    return []
  }
}

async function resolvePatterns(
  repoPath: string,
  listings: readonly PatternListing[],
  options: GitRuntimeOptions
): Promise<string[]> {
  try {
    const matches = (
      await Promise.all(listings.map((listing) => listPatternMatches(repoPath, listing, options)))
    ).flat()
    const candidates = [...new Set(matches)]
      // The copier normalizes names, which would point it at a different file.
      .filter((path) => {
        const safePath = getSafeRelativePath(path, { preserveEdgeSpaces: true })
        return isSafeIncludePath(path) && safePath.safe && safePath.rel === path
      })
      .sort()
    const copyable = await withoutLinkedWorktrees(
      repoPath,
      candidates,
      WORKTREE_INCLUDE_MAX_PATTERN_MATCHES + 1
    )
    if (copyable.length > WORKTREE_INCLUDE_MAX_PATTERN_MATCHES) {
      console.warn(
        `[worktree-include] ${WORKTREE_INCLUDE_FILE} patterns match more than ${WORKTREE_INCLUDE_MAX_PATTERN_MATCHES} paths; copying the first ${WORKTREE_INCLUDE_MAX_PATTERN_MATCHES}`
      )
    }
    return copyable.slice(0, WORKTREE_INCLUDE_MAX_PATTERN_MATCHES)
  } catch (error) {
    // A bad pattern must not cost the user their literal entries.
    console.warn(`[worktree-include] Failed to match ${WORKTREE_INCLUDE_FILE} patterns:`, error)
    return []
  }
}

async function listExcludedPaths(
  repoPath: string,
  patterns: readonly string[],
  folderPatterns: readonly string[],
  options: GitRuntimeOptions
): Promise<string[] | null> {
  const negations = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => pattern.slice(1))
    .filter(Boolean)
  if (negations.length === 0) {
    return []
  }
  if (!patternArgumentsFit(negations)) {
    console.warn(
      `[worktree-include] Skipping literal folder contents: excluded ${WORKTREE_INCLUDE_FILE} patterns are too long to pass to git`
    )
    return null
  }
  try {
    return await listWorktreeIncludePatternCandidates(
      repoPath,
      negations,
      [],
      options,
      folderPatterns
    )
  } catch (error) {
    console.warn(
      `[worktree-include] Failed to list excluded ${WORKTREE_INCLUDE_FILE} paths:`,
      error
    )
    return null
  }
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
    const { paths: literalPaths, folderPatterns } = await resolveLiterals(
      repoPath,
      literals,
      options
    )
    const listings: PatternListing[] = []
    if (folderPatterns.length > 0) {
      const excludedPaths = await listExcludedPaths(repoPath, patterns, folderPatterns, options)
      if (excludedPaths !== null) {
        listings.push({
          patterns: folderPatterns,
          listedPaths: [...literalPaths, ...excludedPaths]
        })
      }
    }
    listings.push({ patterns, listedPaths: literalPaths })
    const patternPaths = await resolvePatterns(repoPath, listings, options)
    // Literal entries go first so a broad pattern cannot use up their copy budget.
    return [...literalPaths, ...patternPaths]
  } catch (error) {
    console.warn(`[worktree-include] Failed to resolve ${WORKTREE_INCLUDE_FILE} paths:`, error)
    return []
  }
}
