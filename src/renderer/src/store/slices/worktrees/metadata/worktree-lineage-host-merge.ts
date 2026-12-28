import type { AppState } from '../../../types'
import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../../shared/worktree/lineage-types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { findFirstIndexedWorktree } from '../../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { findRepoForHost } from '../../../repos/repo-host-identity'
import { reuseEqualRecordMap } from '../../../../lib/catalog-reconciliation/catalog-record-reconciliation'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

const detectedWorktreesByIdCache = new WeakMap<readonly Worktree[], Map<string, Worktree>>()

function findFirstDetectedWorktreeInBucket(
  worktrees: readonly Worktree[] | undefined,
  worktreeId: string
): Worktree | undefined {
  if (!worktrees || worktrees.length === 0) {
    return undefined
  }
  let byId = detectedWorktreesByIdCache.get(worktrees)
  if (!byId) {
    byId = new Map()
    for (const entry of worktrees) {
      // Preserve first-wins semantics of Array.prototype.find within the repoId bucket.
      if (!byId.has(entry.id)) {
        byId.set(entry.id, entry)
      }
    }
    detectedWorktreesByIdCache.set(worktrees, byId)
  }
  return byId.get(worktreeId)
}

export function getWorktreeHostId(
  state: Pick<AppState, 'repos' | 'settings' | 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  worktreeId: string,
  repoHostFallbackCache?: Map<string, ExecutionHostId | null>
): ExecutionHostId | null {
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), worktreeId)
  if (worktree?.hostId) {
    return worktree.hostId
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const detected = findFirstDetectedWorktreeInBucket(
    selectDetectedWorktreesByRepo(state)?.[repoId]?.worktrees,
    worktreeId
  )
  if (detected?.hostId) {
    return detected.hostId
  }
  if (repoHostFallbackCache?.has(repoId)) {
    return repoHostFallbackCache.get(repoId) ?? null
  }
  const repo = findRepoForHost(state.repos, repoId, { settings: state.settings })
  repoHostFallbackCache?.set(repoId, repo ? getRepoExecutionHostId(repo) : null)
  return repo ? getRepoExecutionHostId(repo) : null
}

export function mergeLineageForHost(
  state: Pick<
    AppState,
    'repos' | 'settings' | 'worktreesByRepo' | 'detectedWorktreesByRepo' | 'worktreeLineageById'
  >,
  hostId: ExecutionHostId,
  lineage: Readonly<Record<string, WorktreeLineage>>,
  lineageAtRequestStart?: Readonly<Record<string, WorktreeLineage>>
): Readonly<Record<string, WorktreeLineage>> {
  // Any per-row write since request start wins, including creates, reassignment and deletes the reply would undo.
  const writtenSinceRequestStart = (worktreeId: string): boolean =>
    lineageAtRequestStart !== undefined &&
    lineageAtRequestStart[worktreeId] !== state.worktreeLineageById[worktreeId]
  const repoHostFallbackCache = new Map<string, ExecutionHostId | null>()
  const next: Record<string, WorktreeLineage> = {}
  for (const [worktreeId, existing] of Object.entries(state.worktreeLineageById)) {
    if (
      getWorktreeHostId(state, worktreeId, repoHostFallbackCache) !== hostId ||
      writtenSinceRequestStart(worktreeId)
    ) {
      next[worktreeId] = existing
    }
  }
  for (const [worktreeId, incoming] of Object.entries(lineage)) {
    if (!writtenSinceRequestStart(worktreeId)) {
      next[worktreeId] = incoming
    }
  }
  return reuseEqualRecordMap(state.worktreeLineageById, next)
}

export function mergeWorkspaceLineageForHost(
  state: Pick<AppState, 'repos' | 'settings' | 'worktreesByRepo' | 'detectedWorktreesByRepo'> & {
    workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage>>
  },
  hostId: ExecutionHostId,
  lineage: Readonly<Record<string, WorkspaceLineage>>,
  lineageAtRequestStart?: Readonly<Record<string, WorkspaceLineage>>
): Readonly<Record<string, WorkspaceLineage>> {
  const writtenSinceRequestStart = (childKey: string): boolean =>
    lineageAtRequestStart !== undefined &&
    lineageAtRequestStart[childKey] !== state.workspaceLineageByChildKey[childKey]
  const repoHostFallbackCache = new Map<string, ExecutionHostId | null>()
  const next: Record<string, WorkspaceLineage> = {}
  for (const [childKey, existing] of Object.entries(state.workspaceLineageByChildKey)) {
    const childScope = parseWorkspaceKey(existing.childWorkspaceKey)
    const childHostId =
      childScope?.type === 'worktree'
        ? getWorktreeHostId(state, childScope.worktreeId, repoHostFallbackCache)
        : null
    // A focused host refresh can no longer prove unknown-host child rows are current.
    if (
      childScope?.type !== 'worktree' ||
      (childHostId !== null && childHostId !== hostId) ||
      writtenSinceRequestStart(childKey)
    ) {
      next[childKey] = existing
    }
  }
  for (const [childKey, incoming] of Object.entries(lineage)) {
    if (!writtenSinceRequestStart(childKey)) {
      next[childKey] = incoming
    }
  }
  return reuseEqualRecordMap(state.workspaceLineageByChildKey, next)
}
