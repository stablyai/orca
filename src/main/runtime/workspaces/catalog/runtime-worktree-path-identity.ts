import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { GitWorktreeInfo, Worktree } from '../../../../shared/worktree/types'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { splitWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { normalizeLocalBranchName } from './runtime-worktree-selection'

export type ResolvedWorktree = Worktree & {
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  lineage: WorktreeLineage | null
  git: GitWorktreeInfo
}

export function branchSelectorMatches(branch: string, selector: string): boolean {
  // Git plumbing may report local branches with or without refs/heads/.
  return normalizeLocalBranchName(branch) === normalizeLocalBranchName(selector)
}

export function runtimePathsEqual(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

export function createIncrementalResolvedWorktreeLookup(
  resolvedWorktrees: ResolvedWorktree[]
): (worktreeId: string) => ResolvedWorktree | undefined {
  const worktreeByIdentity = new Map<string, ResolvedWorktree>()
  let indexedCount = 0
  return (worktreeId) => {
    const lookupKey = worktreeIdentityKey(worktreeId)
    const indexed = worktreeByIdentity.get(lookupKey)
    if (indexed) {
      return indexed
    }
    while (indexedCount < resolvedWorktrees.length) {
      const worktree = resolvedWorktrees[indexedCount]
      indexedCount += 1
      const key = worktreeIdentityKey(worktree.id)
      // Preserve Array.find's first match when normalized identities collide.
      if (!worktreeByIdentity.has(key)) {
        worktreeByIdentity.set(key, worktree)
      }
      if (key === lookupKey) {
        return worktreeByIdentity.get(key)
      }
    }
    return undefined
  }
}

type TerminalSessionKeyedMaps = readonly (object | undefined)[]
// Per-map index (null marks an identity two differently spelled keys share): unchanged maps hit O(1) across writes.
const perMapIdentityIndexes = new WeakMap<object, Map<string, string | null>>()
const WORKTREE_IDENTITY_KEY_CACHE_LIMIT = 20_000
const worktreeIdentityKeyCache = new Map<string, string>()

function cachedWorktreeIdentityKey(worktreeId: string): string {
  const cached = worktreeIdentityKeyCache.get(worktreeId)
  if (cached !== undefined) {
    return cached
  }
  const key = worktreeIdentityKey(worktreeId)
  if (worktreeIdentityKeyCache.size >= WORKTREE_IDENTITY_KEY_CACHE_LIMIT) {
    worktreeIdentityKeyCache.clear()
  }
  worktreeIdentityKeyCache.set(worktreeId, key)
  return key
}

function terminalSessionKeyedMaps(session: WorkspaceSessionState): TerminalSessionKeyedMaps {
  return [
    session.tabsByWorktree,
    session.tabGroups,
    session.tabGroupLayouts,
    session.activeTabIdByWorktree,
    session.activeGroupIdByWorktree
  ]
}

function getMapIdentityIndex(map: object): Map<string, string | null> {
  const cached = perMapIdentityIndexes.get(map)
  if (cached) {
    return cached
  }
  const idByIdentity = new Map<string, string | null>()
  for (const worktreeId of Object.keys(map)) {
    const key = cachedWorktreeIdentityKey(worktreeId)
    const existing = idByIdentity.get(key)
    if (existing === undefined) {
      idByIdentity.set(key, worktreeId)
    } else if (existing !== worktreeId) {
      idByIdentity.set(key, null)
    }
  }
  perMapIdentityIndexes.set(map, idByIdentity)
  return idByIdentity
}

export function resolveTerminalSessionWorktreeId(
  session: WorkspaceSessionState,
  targetWorktreeId: string
): string | null {
  const targetKey = cachedWorktreeIdentityKey(targetWorktreeId)
  let resolved: string | undefined
  for (const map of terminalSessionKeyedMaps(session)) {
    if (!map) {
      continue
    }
    const match = getMapIdentityIndex(map).get(targetKey)
    if (match === undefined) {
      continue
    }
    if (match === null) {
      return null
    }
    if (resolved === undefined) {
      resolved = match
    } else if (resolved !== match) {
      return null
    }
  }
  return resolved ?? targetWorktreeId
}

export function inferWorktreeIdFromPtyId(ptyId: string): string | null {
  return parsePtySessionId(ptyId).worktreeId
}

/** The workspace a terminal is filed under: the teammate's own workspace its id was minted for, when
 *  it runs in `worktreeId` (that workspace's Home); else `worktreeId`, or with none the id's own. */
export function filedWorkspaceOf(sessionId: string, worktreeId?: string): string | null {
  const minted = inferWorktreeIdFromPtyId(sessionId)
  if (worktreeId === undefined) {
    return minted
  }
  return minted && minted !== worktreeId && physicalWorkspaceOf(minted) === worktreeId
    ? minted
    : worktreeId
}

export function parseRuntimeWorktreeId(
  worktreeId: string
): { repoId: string; worktreePath: string } | null {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed?.repoId) {
    return null
  }
  if (!parsed.worktreePath) {
    return null
  }
  return parsed
}

export function includeTargetResolvedWorktree(
  resolvedWorktrees: ResolvedWorktree[],
  targetWorktree: ResolvedWorktree | null
): ResolvedWorktree[] {
  if (!targetWorktree || resolvedWorktrees.some((worktree) => worktree.id === targetWorktree.id)) {
    return resolvedWorktrees
  }
  return [...resolvedWorktrees, targetWorktree]
}

export function findResolvedWorktreeIdForPath(
  resolvedWorktrees: ResolvedWorktree[],
  cwd: string,
  targetWorktreeId?: string | null
): string | null {
  if (!cwd) {
    return null
  }
  const matches = resolvedWorktrees
    .filter((worktree) => isPathInsideOrEqual(worktree.path, cwd))
    .sort((left, right) => right.path.length - left.path.length)
  // Folder siblings share cwd: prefer the caller's target only among deepest-path ties, never over a nested worktree.
  const deepest = matches.filter((worktree) => worktree.path.length === matches[0]?.path.length)
  return (
    (deepest.length > 1
      ? deepest.find((worktree) => worktree.id === targetWorktreeId)?.id
      : undefined) ??
    matches[0]?.id ??
    null
  )
}
