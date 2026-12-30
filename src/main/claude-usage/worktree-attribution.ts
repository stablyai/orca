import { realpath } from 'node:fs/promises'
import {
  defaultUsageProjectLabel,
  normalizeComparablePath
} from '../usage/worktree-attribution/usage-path-comparison'
import type { ClaudeUsageAttributedTurn, ClaudeUsageParsedTurn } from './types'
import { localDayFromTimestamp } from '../usage/reporting/usage-local-day'

export type ClaudeUsageWorktreeRef = {
  repoId: string
  worktreeId: string
  path: string
  displayName: string
}

type ClaudeUsageWorktreeEntry = [string, ClaudeUsageWorktreeRef]

const sortedWorktreeEntriesByLookup = new WeakMap<
  Map<string, ClaudeUsageWorktreeRef>,
  ClaudeUsageWorktreeEntry[]
>()

async function canonicalizePath(pathValue: string): Promise<string> {
  try {
    const resolved = await realpath(pathValue)
    return normalizeComparablePath(resolved)
  } catch {
    return normalizeComparablePath(pathValue)
  }
}

function isContainedPath(parentPath: string, childPath: string): boolean {
  const parent = normalizeComparablePath(parentPath).replace(/\/+$/, '')
  const child = normalizeComparablePath(childPath).replace(/\/+$/, '')
  return child === parent || child.startsWith(`${parent}/`)
}

function findContainingWorktree(
  cwd: string,
  worktreeLookup: Map<string, ClaudeUsageWorktreeRef>
): ClaudeUsageWorktreeRef | null {
  const normalizedCwd = normalizeComparablePath(cwd)
  const exact = worktreeLookup.get(normalizedCwd)
  if (exact) {
    return exact
  }

  for (const [worktreePath, worktree] of getSortedWorktreeEntries(worktreeLookup)) {
    if (isContainedPath(worktreePath, normalizedCwd)) {
      return worktree
    }
  }

  return null
}

function getSortedWorktreeEntries(
  worktreeLookup: Map<string, ClaudeUsageWorktreeRef>
): ClaudeUsageWorktreeEntry[] {
  const cached = sortedWorktreeEntriesByLookup.get(worktreeLookup)
  if (cached) {
    return cached
  }
  const sorted = [...worktreeLookup.entries()].sort(
    ([leftPath], [rightPath]) => rightPath.length - leftPath.length
  )
  sortedWorktreeEntriesByLookup.set(worktreeLookup, sorted)
  return sorted
}

export async function buildWorktreeLookup(
  worktrees: ClaudeUsageWorktreeRef[]
): Promise<Map<string, ClaudeUsageWorktreeRef>> {
  const lookup = new Map<string, ClaudeUsageWorktreeRef>()
  for (const worktree of worktrees) {
    lookup.set(await canonicalizePath(worktree.path), worktree)
  }
  return lookup
}

type ResolvedTurnLocation = {
  repoId: string | null
  worktreeId: string | null
  projectKey: string
  projectLabel: string
}

const UNSCOPED_LOCATION: ResolvedTurnLocation = {
  repoId: null,
  worktreeId: null,
  projectKey: 'unscoped',
  projectLabel: defaultUsageProjectLabel(null)
}

export async function attributeClaudeUsageTurns(
  turns: ClaudeUsageParsedTurn[],
  worktreeLookup: Map<string, ClaudeUsageWorktreeRef>
): Promise<ClaudeUsageAttributedTurn[]> {
  const attributed: ClaudeUsageAttributedTurn[] = []
  const locationByCwd = new Map<string, ResolvedTurnLocation>()

  for (const turn of turns) {
    const day = localDayFromTimestamp(turn.timestamp)
    if (!day) {
      continue
    }

    let location: ResolvedTurnLocation = UNSCOPED_LOCATION
    if (turn.cwd) {
      let cached = locationByCwd.get(turn.cwd)
      if (cached === undefined) {
        const canonicalCwd = await canonicalizePath(turn.cwd)
        const worktree = findContainingWorktree(canonicalCwd, worktreeLookup)
        cached = worktree
          ? {
              repoId: worktree.repoId,
              worktreeId: worktree.worktreeId,
              projectKey: `worktree:${worktree.worktreeId}`,
              projectLabel: worktree.displayName
            }
          : {
              repoId: null,
              worktreeId: null,
              projectKey: `cwd:${normalizeComparablePath(turn.cwd)}`,
              projectLabel: defaultUsageProjectLabel(turn.cwd)
            }
        locationByCwd.set(turn.cwd, cached)
      }
      location = cached
    }

    attributed.push({
      sessionId: turn.sessionId,
      timestamp: turn.timestamp,
      model: turn.model,
      cwd: turn.cwd,
      gitBranch: turn.gitBranch,
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      cacheReadTokens: turn.cacheReadTokens,
      cacheWriteTokens: turn.cacheWriteTokens,
      cacheWrite1hTokens: turn.cacheWrite1hTokens,
      day,
      projectKey: location.projectKey,
      projectLabel: location.projectLabel,
      repoId: location.repoId,
      worktreeId: location.worktreeId
    } satisfies Record<keyof ClaudeUsageAttributedTurn, unknown> & ClaudeUsageAttributedTurn)
  }

  return attributed
}
