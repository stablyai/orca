import { posix, win32 } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import type { WatchedWorktreeStructureAttribution } from '../../catalog/orca-worktree-mutation-echo'
import {
  EMPTY_HEAD_IDENTITY_SCOPE,
  FULL_HEAD_IDENTITY_SCOPE,
  headIdentityScopeForEntry,
  LISTING_HEAD_IDENTITY_SCOPE,
  mergeHeadIdentityScopes,
  PACKED_REFS_HEAD_IDENTITY_SCOPE,
  PRIMARY_HEAD_IDENTITY_SCOPE,
  type WorktreeHeadIdentityScope
} from '../head-identity/worktree-head-identity-scope'

type WorktreeBaseWatcherEvent = {
  type: 'create' | 'update' | 'delete'
  path: string
  resync?: boolean
}

type WorktreeBaseChangeClass = {
  structureRepoIds: string[]
  structureAttribution?: WatchedWorktreeStructureAttribution
  gitStatusRepoIds: string[]
  // Head moves refresh status plus head identity; index churn must stay status-only.
  headIdentityRepoIds: string[]
  // Linked HEAD leaf writes: listed heads moved without structure; identity reads replace the local re-list.
  headMoveRepoIds: string[]
  headMoveAttribution?: WatchedWorktreeStructureAttribution
  // Every classification states its scope; EMPTY proves no head moved.
  headIdentityScope: WorktreeHeadIdentityScope
  // Attribute status to worktrees; FULL means the change cannot be narrowed.
  gitStatusScope: WorktreeHeadIdentityScope
}

export type WorktreeBaseWatchKind = 'base' | 'git-common' | 'git-root-recovery'

export type WorktreeBaseRepoWatchConfig = {
  repoId: string
  repoName: string
  nestWorkspaces: boolean
  // WSL-mirrored gitdir paths need not match listed rows, so identity patches cannot replace a re-list.
  headMovesNeedListing?: boolean
  // A separated gitdir's main row is this checkout (core.worktree), not the common dir's parent.
  primaryCheckoutPath?: string
}

export type WorktreeBaseWatchTarget = {
  key: string
  kind: WorktreeBaseWatchKind
  path: string
  repos: Map<string, WorktreeBaseRepoWatchConfig>
  /** Exact upstream leaf selected by accepted active-worktree status. */
  gitStatusRefPaths?: ReadonlySet<string>
}

export function pathRelativeToWorktreeWatchRoot(
  rootPath: string,
  candidatePath: string
): string[] | null {
  const relativePath = relativePathInsideRoot(rootPath, candidatePath)
  if (relativePath === null) {
    return null
  }
  return relativePath.split(/[\\/]+/).filter(Boolean)
}

function isRootCompletionEvent(parts: string[], config: WorktreeBaseRepoWatchConfig): boolean {
  if (config.nestWorkspaces) {
    return (
      parts.length === 2 &&
      normalizeRuntimePathForComparison(parts[0]) ===
        normalizeRuntimePathForComparison(config.repoName)
    )
  }
  return parts.length === 1
}

// Root creation may precede Git registration; .git marks checkout completion.
function isGitMarkerCompletionEvent(parts: string[], config: WorktreeBaseRepoWatchConfig): boolean {
  if (config.nestWorkspaces) {
    return (
      parts.length === 3 &&
      normalizeRuntimePathForComparison(parts[0]) ===
        normalizeRuntimePathForComparison(config.repoName) &&
      parts[2] === '.git'
    )
  }
  return parts.length === 2 && parts[1] === '.git'
}

function matchingBaseRepoIds(
  target: WorktreeBaseWatchTarget,
  parts: string[],
  eventType: string
): string[] {
  const repoIds: string[] = []
  for (const config of target.repos.values()) {
    if (
      isGitMarkerCompletionEvent(parts, config) ||
      (eventType === 'delete' && isRootCompletionEvent(parts, config))
    ) {
      repoIds.push(config.repoId)
    }
  }
  return repoIds
}

// Primary metadata affects checkout state; config.worktree changes only listing structure.
const GIT_COMMON_PRIMARY_STRUCTURAL_SCOPES = new Map<string, WorktreeHeadIdentityScope>([
  ['HEAD', PRIMARY_HEAD_IDENTITY_SCOPE],
  ['config.worktree', EMPTY_HEAD_IDENTITY_SCOPE]
])
const GIT_COMMON_LINKED_STRUCTURAL_FILES = new Set(['gitdir', 'locked', 'config.worktree'])
// gitdir affects identity; locked/config.worktree change structure without moving heads.
const GIT_COMMON_LINKED_HEAD_SOURCE_FILES = new Set(['gitdir'])
const GIT_COMMON_LINKED_STATUS_FILES = new Set(['index'])

// logs/HEAD captures amend/reset moves without index/HEAD leaf writes; status-only churn never appends it.
function isHeadLogParts(parts: string[], offset: number): boolean {
  return parts.length === offset + 2 && parts[offset] === 'logs' && parts[offset + 1] === 'HEAD'
}

// Only the active status result's exact upstream ref crosses the refs/** cutoff.
function isBoundUpstreamRef(
  target: WorktreeBaseWatchTarget,
  eventPath: string,
  parts: string[]
): boolean {
  if (parts.length < 2 || parts[0] !== 'refs' || parts.at(-1)?.endsWith('.lock')) {
    return false
  }
  const eventKey = normalizeRuntimePathForComparison(eventPath)
  return [...(target.gitStatusRefPaths ?? [])].some(
    (path) => normalizeRuntimePathForComparison(path) === eventKey
  )
}

function allRepoIds(target: WorktreeBaseWatchTarget): string[] {
  return [...target.repos.keys()]
}

const NO_CHANGE: WorktreeBaseChangeClass = {
  structureRepoIds: [],
  gitStatusRepoIds: [],
  headIdentityRepoIds: [],
  headMoveRepoIds: [],
  headIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
  gitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE
}

function structuralChange(
  repoIds: string[],
  headIdentityScope: WorktreeHeadIdentityScope = EMPTY_HEAD_IDENTITY_SCOPE,
  structureAttribution?: WatchedWorktreeStructureAttribution
): WorktreeBaseChangeClass {
  return {
    structureRepoIds: repoIds,
    ...(structureAttribution ? { structureAttribution } : {}),
    gitStatusRepoIds: [],
    headIdentityRepoIds: [],
    headMoveRepoIds: [],
    headIdentityScope,
    gitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE
  }
}

function gitStatusChange(
  repoIds: string[],
  gitStatusScope: WorktreeHeadIdentityScope
): WorktreeBaseChangeClass {
  return {
    structureRepoIds: [],
    gitStatusRepoIds: repoIds,
    headIdentityRepoIds: [],
    headMoveRepoIds: [],
    headIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    gitStatusScope
  }
}

function headIdentityChange(
  repoIds: string[],
  headIdentityScope: WorktreeHeadIdentityScope,
  headMoveRepoIds: string[] = [],
  headMoveAttribution?: WatchedWorktreeStructureAttribution
): WorktreeBaseChangeClass {
  return {
    structureRepoIds: [],
    gitStatusRepoIds: [],
    headIdentityRepoIds: repoIds,
    headMoveRepoIds,
    ...(headMoveAttribution ? { headMoveAttribution } : {}),
    headIdentityScope,
    // Shared branch moves can change any checkout's local upstream; refs/heads are not polled directly.
    gitStatusScope: FULL_HEAD_IDENTITY_SCOPE
  }
}

// Git common worktree metadata avoids watching high-churn checkout contents.
function classifyGitCommonEvent(
  target: WorktreeBaseWatchTarget,
  event: WorktreeBaseWatcherEvent
): WorktreeBaseChangeClass {
  const parts = pathRelativeToWorktreeWatchRoot(target.path, event.path)
  if (!parts) {
    return NO_CHANGE
  }
  const repoIds = allRepoIds(target)
  if (parts.length === 1) {
    if (parts[0] === 'worktrees') {
      // Admin-root replacement or watch resync invalidates the watcher's view of every entry.
      return structuralChange(
        repoIds,
        FULL_HEAD_IDENTITY_SCOPE,
        event.type === 'delete' || event.resync ? { kind: 'external' } : undefined
      )
    }
    const primaryScope = GIT_COMMON_PRIMARY_STRUCTURAL_SCOPES.get(parts[0])
    if (primaryScope) {
      return structuralChange(repoIds, primaryScope, { kind: 'external' })
    }
    if (parts[0] === 'packed-refs') {
      // Packing refs moves branch OIDs without adding/removing worktrees; resolve cached branches in place.
      return headIdentityChange(repoIds, PACKED_REFS_HEAD_IDENTITY_SCOPE, repoIds, {
        kind: 'external'
      })
    }
    if (parts[0] === 'index') {
      return gitStatusChange(repoIds, PRIMARY_HEAD_IDENTITY_SCOPE)
    }
    if (parts[0] === 'config') {
      // External push -u changes shared upstream config without moving a head or listing.
      return gitStatusChange(repoIds, FULL_HEAD_IDENTITY_SCOPE)
    }
    return NO_CHANGE
  }
  if (parts[0] !== 'worktrees') {
    if (isHeadLogParts(parts, 0)) {
      return headIdentityChange(repoIds, PRIMARY_HEAD_IDENTITY_SCOPE)
    }
    // Bound to the active status result, so it must reach it whoever wrote it.
    if (isBoundUpstreamRef(target, event.path, parts)) {
      return gitStatusChange(repoIds, FULL_HEAD_IDENTITY_SCOPE)
    }
    return NO_CHANGE
  }
  if (parts.length === 2) {
    // Reused admin-directory names need identity invalidation beyond a listing-only refresh.
    return event.type === 'update'
      ? NO_CHANGE
      : structuralChange(
          repoIds,
          mergeHeadIdentityScopes(LISTING_HEAD_IDENTITY_SCOPE, headIdentityScopeForEntry(parts[1])),
          {
            kind: 'git-admin-entry',
            entryName: parts[1],
            ...(event.type === 'delete' ? { isDelete: true } : {})
          }
        )
  }
  if (parts.length === 3) {
    if (parts[2] === 'HEAD') {
      // A vanished HEAD may be a removal in progress; only writes keep the entry listed.
      return event.type === 'delete'
        ? structuralChange(repoIds, headIdentityScopeForEntry(parts[1]), {
            kind: 'git-admin-entry',
            entryName: parts[1],
            isDelete: true
          })
        : headIdentityChange(repoIds, headIdentityScopeForEntry(parts[1]), repoIds, {
            kind: 'git-admin-entry',
            entryName: parts[1],
            mutableState: true
          })
    }
    if (GIT_COMMON_LINKED_STRUCTURAL_FILES.has(parts[2])) {
      const isDelete = event.type === 'delete'
      return structuralChange(
        repoIds,
        GIT_COMMON_LINKED_HEAD_SOURCE_FILES.has(parts[2])
          ? headIdentityScopeForEntry(parts[1])
          : EMPTY_HEAD_IDENTITY_SCOPE,
        {
          kind: 'git-admin-entry',
          entryName: parts[1],
          ...(isDelete && parts[2] !== 'locked' ? { isDelete: true } : {}),
          ...(!isDelete && parts[2] === 'config.worktree' ? { mutableState: true } : {})
        }
      )
    }
    if (GIT_COMMON_LINKED_STATUS_FILES.has(parts[2])) {
      return gitStatusChange(repoIds, headIdentityScopeForEntry(parts[1]))
    }
  }
  if (isHeadLogParts(parts, 2)) {
    return headIdentityChange(repoIds, headIdentityScopeForEntry(parts[1]))
  }
  return NO_CHANGE
}

function worktreePathForBaseEvent(parts: readonly string[], eventPath: string): string {
  if (parts.at(-1) !== '.git') {
    return eventPath
  }
  return isWindowsAbsolutePathLike(eventPath) ? win32.dirname(eventPath) : posix.dirname(eventPath)
}

function classifyBaseEvent(
  target: WorktreeBaseWatchTarget,
  event: WorktreeBaseWatcherEvent
): WorktreeBaseChangeClass {
  const parts = pathRelativeToWorktreeWatchRoot(target.path, event.path)
  if (!parts) {
    return NO_CHANGE
  }
  const repoIds = matchingBaseRepoIds(target, parts, event.type)
  return repoIds.length > 0
    ? structuralChange(repoIds, EMPTY_HEAD_IDENTITY_SCOPE, {
        kind: 'worktree-path',
        path: worktreePathForBaseEvent(parts, event.path),
        ...(event.type === 'delete' ? { isDelete: true } : {})
      })
    : NO_CHANGE
}

export function classifyWorktreeBaseChange(
  target: WorktreeBaseWatchTarget,
  event: WorktreeBaseWatcherEvent
): WorktreeBaseChangeClass {
  return target.kind === 'git-common'
    ? classifyGitCommonEvent(target, event)
    : classifyBaseEvent(target, event)
}
