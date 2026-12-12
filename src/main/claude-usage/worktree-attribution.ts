import { realpath } from 'node:fs/promises'
import { resolveUsageWorktreePaths } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { ClaudeUsageAttributedTurn, ClaudeUsageParsedTurn } from './types'

import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'

export type ClaudeUsageWorktreeRef = UsageScanWorktreeRef

export type ClaudeUsageWorktreeLookup = (cwd: string) => Promise<ClaudeUsageWorktreeRef | null>

function getDefaultProjectLabel(cwd: string | null): string {
  if (!cwd) {
    return 'Unknown location'
  }
  const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length >= 2) {
    return parts.slice(-2).join('/')
  }
  return parts.at(-1) ?? cwd
}

async function resolvePath(pathValue: string): Promise<string | null> {
  try {
    return normalizeComparablePath(await realpath(pathValue))
  } catch {
    return null
  }
}

function normalizeComparablePath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

type WorktreeLocation = { path: string; target: string; worktree: ClaudeUsageWorktreeRef }

function lookupByAncestor(
  entries: Map<string, WorktreeLocation>,
  cwd: string
): WorktreeLocation | undefined {
  let path = cwd.replace(/\/+$/, '')
  for (;;) {
    const entry = entries.get(path)
    if (entry !== undefined) {
      return entry
    }
    const separator = path.lastIndexOf('/')
    if (separator === -1) {
      return undefined
    }
    path = path.slice(0, separator)
  }
}

function localDayFromTimestamp(timestamp: string): string | null {
  const parsed = new Date(timestamp)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export async function buildWorktreeLookup(
  worktrees: ClaudeUsageWorktreeRef[]
): Promise<ClaudeUsageWorktreeLookup> {
  const canonical = new Map<string, WorktreeLocation>()
  const fallback = new Map<string, WorktreeLocation>()
  for (const worktree of await resolveUsageWorktreePaths(worktrees)) {
    const path = normalizeComparablePath(worktree.path).replace(/\/+$/, '')
    const target = normalizeComparablePath(worktree.canonicalPath ?? worktree.path).replace(
      /\/+$/,
      ''
    )
    canonical.set(target, { path: target, target, worktree })
    fallback.set(path, { path, target, worktree })
  }
  for (const [target, entry] of canonical) {
    fallback.set(target, entry)
  }
  return async (cwd) => {
    const resolved = await resolvePath(cwd)
    if (resolved !== null) {
      return lookupByAncestor(canonical, resolved)?.worktree ?? null
    }
    const literal = normalizeComparablePath(cwd)
    const match = lookupByAncestor(fallback, literal)
    if (!match || match.path === match.target) {
      return match?.worktree ?? null
    }
    // A formerly reachable alias can contain a more specific registered physical worktree.
    const mapped = match.target + literal.slice(match.path.length)
    const nested = lookupByAncestor(canonical, mapped)
    return nested && nested.path !== match.target ? nested.worktree : match.worktree
  }
}

export async function attributeClaudeUsageTurns(
  turns: ClaudeUsageParsedTurn[],
  worktreeLookup: ClaudeUsageWorktreeLookup
): Promise<ClaudeUsageAttributedTurn[]> {
  const attributed: ClaudeUsageAttributedTurn[] = []
  const worktreeByCwd = new Map<string, ClaudeUsageWorktreeRef | null>()

  for (const turn of turns) {
    const day = localDayFromTimestamp(turn.timestamp)
    if (!day) {
      continue
    }

    let repoId: string | null = null
    let worktreeId: string | null = null
    let projectKey = 'unscoped'
    let projectLabel = getDefaultProjectLabel(turn.cwd)

    if (turn.cwd) {
      let worktree = worktreeByCwd.get(turn.cwd)
      if (worktree === undefined) {
        worktree = await worktreeLookup(turn.cwd)
        worktreeByCwd.set(turn.cwd, worktree)
      }
      if (worktree) {
        repoId = worktree.repoId
        worktreeId = worktree.worktreeId
        projectKey = `worktree:${worktreeId}`
        projectLabel = worktree.displayName
      } else {
        projectKey = `cwd:${normalizeComparablePath(turn.cwd)}`
      }
    }

    attributed.push({
      ...turn,
      day,
      projectKey,
      projectLabel,
      repoId,
      worktreeId
    })
  }

  return attributed
}
