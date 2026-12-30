import type { AppStoreSet } from '../../../types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import type {
  HostQualifiedKnownWorktreeResult,
  SshExecutionHostId
} from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { areDetectedWorktreeResultsEqual } from './worktree-catalog-visibility'
import { catalogRowsEqual } from '../../../../lib/catalog-reconciliation/catalog-row-reconciliation'
import {
  getProjectHostSetupForRepoHost,
  repoHasExactlyOneExecutionHostOwner,
  toVisibleWorktrees,
  withRepoHostOwnership,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from './worktree-host-ownership'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { isDetectedWorktreeListResult } from './detected-worktree-provider-request'
import { getAuthoritativelyRemovedWorktreeIds } from './authoritative-worktree-removal-memory'
import type { WorktreeHostMatchOptions } from './worktree-slice-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { MAX_KNOWN_WORKTREE_BATCH_REQUESTS } from '#shared/worktree/catalog/detected-worktree-provider-contract'

export function appendMissingWorktreesForHost<
  T extends { id: string; hostId?: ExecutionHostId; runtimeOwnerEnvironmentId?: string }
>(
  current: readonly T[] | undefined,
  incoming: readonly T[],
  hostId: ExecutionHostId,
  options: WorktreeHostMatchOptions
): T[] {
  const existing = current ?? []
  const existingHostIds = new Set(
    existing
      .filter((worktree) => worktreeMatchesHost(worktree, hostId, options))
      .map(({ id }) => id)
  )
  const missing = incoming.filter((worktree) => !existingHostIds.has(worktree.id))
  if (missing.length === 0) {
    return [...existing]
  }
  // Why: land inside the host's block like mergeWorktreesForHost does, else these rows sit past sibling hosts and visibly jump once the authoritative scan splices them back.
  const lastHostIndex = existing.findLastIndex((worktree) =>
    worktreeMatchesHost(worktree, hostId, options)
  )
  if (lastHostIndex === -1) {
    return [...existing, ...missing]
  }
  return [...existing.slice(0, lastHostIndex + 1), ...missing, ...existing.slice(lastHostIndex + 1)]
}

export function isAdmittedKnownSshWorktreeResult(
  result: HostQualifiedKnownWorktreeResult,
  repoId: string,
  executionHostId: SshExecutionHostId
): result is Extract<HostQualifiedKnownWorktreeResult, { status: 'complete' }> {
  return (
    result.status === 'complete' &&
    result.repoId === repoId &&
    result.executionHostId === executionHostId &&
    isDetectedWorktreeListResult(result.result) &&
    result.result.repoId === repoId &&
    result.result.authoritative === false
  )
}

const inflightKnownSshWorktreeFetches = new Map<
  string,
  Promise<DetectedWorktreeListResult | null>
>()

// Deduplicate fallback reads/merges like authoritative scans; concurrent refresh triggers otherwise repeat the same repo/host IPC.
export async function fetchKnownSshWorktreesForRepo(
  set: AppStoreSet,
  repoId: string,
  executionHostId: SshExecutionHostId
): Promise<DetectedWorktreeListResult | null> {
  const coalesceKey = `${repoId}\0${executionHostId}`
  const inflight = inflightKnownSshWorktreeFetches.get(coalesceKey)
  if (inflight) {
    return await inflight
  }
  const request = runKnownSshWorktreeFetch(set, repoId, executionHostId).finally(() => {
    inflightKnownSshWorktreeFetches.delete(coalesceKey)
  })
  inflightKnownSshWorktreeFetches.set(coalesceKey, request)
  return await request
}

export async function runKnownSshWorktreeFetch(
  set: AppStoreSet,
  repoId: string,
  executionHostId: SshExecutionHostId
): Promise<DetectedWorktreeListResult | null> {
  // Why: reads the local store only, so a runtime-hub session (whose repo ids live on the hub) always gets 'rejected' and keeps the pre-existing no-op.
  const listKnown = window.api.worktrees.listKnownForExecutionHost
  if (typeof listKnown !== 'function') {
    return null
  }
  return admitKnownSshWorktreeResult(
    set,
    repoId,
    executionHostId,
    await listKnown({ repoId, executionHostId })
  )
}

/** Batched reads by `repoId\0hostId`; each resolves with its own chunk to whether its rows were admitted. */
export function prefetchKnownSshWorktreesForRepos(
  set: AppStoreSet,
  requests: readonly { repoId: string; executionHostId: SshExecutionHostId }[]
): Map<string, Promise<boolean>> {
  const admissions = new Map<string, Promise<boolean>>()
  if (requests.length === 0) {
    return admissions
  }
  const listKnownBatch = window.api.worktrees.listKnownForExecutionHosts
  // Without the batch IPC, callers read each uncovered repo individually.
  if (typeof listKnownBatch !== 'function') {
    return admissions
  }
  let previousChunk: Promise<unknown> = Promise.resolve()
  for (let offset = 0; offset < requests.length; offset += MAX_KNOWN_WORKTREE_BATCH_REQUESTS) {
    const batch = requests.slice(offset, offset + MAX_KNOWN_WORKTREE_BATCH_REQUESTS)
    const chunk = previousChunk
      .then(() => listKnownBatch({ requests: batch }))
      .then((results) =>
        batch.map(({ repoId, executionHostId }, index) => {
          const result = results?.[index]
          return !!result && !!admitKnownSshWorktreeResult(set, repoId, executionHostId, result)
        })
      )
      .catch((err): boolean[] => {
        console.error('Failed to fetch persisted SSH worktrees:', err)
        return []
      })
    previousChunk = chunk
    batch.forEach(({ repoId, executionHostId }, index) => {
      admissions.set(
        `${repoId}\0${executionHostId}`,
        chunk.then((admitted) => admitted[index] ?? false)
      )
    })
  }
  return admissions
}

function admitKnownSshWorktreeResult(
  set: AppStoreSet,
  repoId: string,
  executionHostId: SshExecutionHostId,
  result: HostQualifiedKnownWorktreeResult
): DetectedWorktreeListResult | null {
  if (!isAdmittedKnownSshWorktreeResult(result, repoId, executionHostId)) {
    return null
  }
  // Why: persisted SSH metadata outlives the remote worktree, so drop rows a completed scan already proved gone.
  const suppressedIds = getAuthoritativelyRemovedWorktreeIds(executionHostId)
  const known =
    suppressedIds && suppressedIds.size > 0
      ? {
          ...result.result,
          worktrees: result.result.worktrees.filter((worktree) => !suppressedIds.has(worktree.id))
        }
      : result.result
  let admitted = false
  set((state) => {
    // Why: the provider can connect during the await; authoritative rows already replaced this host, so appending stale metadata would resurrect purged worktrees.
    if (
      getCurrentDirectSshAuthority(state, executionHostId) ||
      !repoHasExactlyOneExecutionHostOwner(state, repoId, executionHostId, false)
    ) {
      return state
    }
    admitted = true
    const setup = getProjectHostSetupForRepoHost(state, repoId, executionHostId)
    const matchOptions = worktreeHostMatchOptions(state, repoId, executionHostId)
    const incomingDetected = known.worktrees.map((worktree) =>
      withRepoHostOwnership(worktree, executionHostId, setup)
    )
    const priorDetected = state.detectedWorktreesByRepo[repoId]
    // Merge only fallback rows; repo-wide authority/source may belong to a sibling host and must not be demoted.
    const detected = {
      ...(priorDetected ?? known),
      worktrees: appendMissingWorktreesForHost(
        priorDetected?.worktrees,
        incomingDetected,
        executionHostId,
        matchOptions
      )
    }
    const worktrees = appendMissingWorktreesForHost(
      state.worktreesByRepo[repoId],
      toVisibleWorktrees(known, executionHostId, setup),
      executionHostId,
      matchOptions
    )
    const worktreesChanged = !catalogRowsEqual(state.worktreesByRepo[repoId], worktrees)
    const detectedChanged = !areDetectedWorktreeResultsEqual(
      state.detectedWorktreesByRepo[repoId],
      detected
    )
    if (!worktreesChanged && !detectedChanged) {
      return state
    }
    return {
      ...(worktreesChanged
        ? {
            worktreesByRepo: replaceRecordEntries(state.worktreesByRepo, [[repoId, worktrees]]),
            sortEpoch: state.sortEpoch + 1
          }
        : {}),
      ...(detectedChanged
        ? { detectedWorktreesByRepo: { ...state.detectedWorktreesByRepo, [repoId]: detected } }
        : {})
    }
  })
  return admitted ? known : null
}
