import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  dropPathsUnderReturnedDirectories,
  resolvePatternIncludeCandidates
} from './worktree-include-candidates'
import {
  isSafeIncludePath,
  literalIncludeRule,
  parseIncludeLine,
  type IncludeRule
} from './worktree-include-patterns'

/** Cross-tool convention for copying selected gitignored paths into new worktrees (#7549). */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude'

const WORKTREE_INCLUDE_MAX_FILE_BYTES = 256 * 1024
const WORKTREE_INCLUDE_MAX_ENTRIES = 1000
// Bound stat fan-out without serializing independent paths.
const WORKTREE_INCLUDE_PATH_STAT_CONCURRENCY = 8

type ParsedWorktreeInclude = {
  // Literal lines: paths anchored to the repo root, resolved by lstat.
  literals: string[]
  // Every accepted line in file order, so the last matching line wins.
  rules: IncludeRule[]
  hasPattern: boolean
  hasPositivePattern: boolean
}

export function parseWorktreeIncludeFile(content: string): ParsedWorktreeInclude {
  const parsed: ParsedWorktreeInclude = {
    literals: [],
    rules: [],
    hasPattern: false,
    hasPositivePattern: false
  }
  const seenLiterals = new Set<string>()
  const acceptedLiterals = new Set<string>()
  let warnedAboutLimit = false
  for (const rawLine of content.split(/\r?\n/)) {
    const line = parseIncludeLine(rawLine)
    if (!line) {
      continue
    }
    if (line.kind === 'rejected') {
      console.warn(
        `[worktree-include] Skipping unsupported ${WORKTREE_INCLUDE_FILE} pattern "${rawLine.trim()}" (${line.reason})`
      )
    } else if (line.kind === 'pattern') {
      parsed.rules.push(line.rule)
      parsed.hasPattern = true
      parsed.hasPositivePattern ||= !line.rule.negated
    } else if (acceptedLiterals.has(line.path)) {
      // A repeated literal still re-includes after a later negation.
      parsed.rules.push(literalIncludeRule(line.path))
    } else if (!seenLiterals.has(line.path)) {
      seenLiterals.add(line.path)
      if (parsed.literals.length >= WORKTREE_INCLUDE_MAX_ENTRIES) {
        if (!warnedAboutLimit) {
          warnedAboutLimit = true
          console.warn(
            `[worktree-include] ${WORKTREE_INCLUDE_FILE} lists more than ${WORKTREE_INCLUDE_MAX_ENTRIES} entries; ignoring the rest`
          )
        }
      } else if (!isSafeIncludePath(line.path)) {
        console.warn(
          `[worktree-include] Skipping unsafe ${WORKTREE_INCLUDE_FILE} path "${line.path}"`
        )
      } else {
        acceptedLiterals.add(line.path)
        parsed.literals.push(line.path)
        parsed.rules.push(literalIncludeRule(line.path))
      }
    }
  }
  return parsed
}

async function readWorktreeIncludeFile(repoPath: string): Promise<string | null> {
  const includePath = join(repoPath, WORKTREE_INCLUDE_FILE)
  try {
    const stats = await lstat(includePath)
    if (!stats.isFile() || stats.size > WORKTREE_INCLUDE_MAX_FILE_BYTES) {
      return null
    }
    return await readFile(includePath, 'utf8')
  } catch {
    return null
  }
}

async function existingLiteralPaths(repoPath: string, literals: string[]): Promise<string[]> {
  const existence = await mapWithConcurrency(
    literals,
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
  return existence.filter((relativePath): relativePath is string => relativePath !== null)
}

function capEntries(sortedPaths: string[]): string[] {
  if (sortedPaths.length <= WORKTREE_INCLUDE_MAX_ENTRIES) {
    return sortedPaths
  }
  console.warn(
    `[worktree-include] ${WORKTREE_INCLUDE_FILE} matches more than ${WORKTREE_INCLUDE_MAX_ENTRIES} paths; ignoring the rest`
  )
  return sortedPaths.slice(0, WORKTREE_INCLUDE_MAX_ENTRIES)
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

    const { literals, rules, hasPattern, hasPositivePattern } = parseWorktreeIncludeFile(content)
    const existing = hasPattern
      ? await resolvePatternIncludeCandidates(
          repoPath,
          rules,
          literals,
          hasPositivePattern,
          options
        )
      : await existingLiteralPaths(repoPath, literals)
    if (existing.length === 0) {
      return []
    }

    // Copying unignored paths would introduce spurious worktree diffs.
    const ignored = new Set(await checkIgnoredPaths(repoPath, existing, options))
    const copyable = existing.filter((relativePath) => ignored.has(relativePath))
    // Only a parent that survives the ignore filter may stand in for its children.
    // Cap last so redundant children cannot crowd out other requested paths.
    return hasPattern
      ? capEntries(dropPathsUnderReturnedDirectories(new Set(copyable)).sort())
      : copyable.sort()
  } catch (error) {
    console.warn(`[worktree-include] Failed to resolve ${WORKTREE_INCLUDE_FILE} paths:`, error)
    return []
  }
}
