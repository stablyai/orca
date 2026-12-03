import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  isTwinRepo,
  listedPartitionHostsForWorktree,
  pickTwinRepoHostId,
  sessionHoldsWorktree,
  type CachedWorktreeHost,
  type TwinRepoHostRow,
  type TwinRepoStore
} from './twin-repo-session-host-index'

const LOCAL_ONLY_HOST_IDS: readonly ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID]
const MAX_MEMO_WORKTREES = 16_384

type TwinWorktreeMemoEntry = {
  cachedWorktrees: readonly CachedWorktreeHost[] | null
  hostIds: readonly ExecutionHostId[]
  sessions: (WorkspaceSessionState | undefined)[]
  holds: boolean[]
  result: ExecutionHostId
}

type StoreTwinMemo = {
  hostIds: readonly ExecutionHostId[]
  lastNonNullWorktrees: readonly CachedWorktreeHost[] | null
  byWorktreeId: Map<string, TwinWorktreeMemoEntry>
}

const twinMemoByStore = new WeakMap<TwinRepoStore, StoreTwinMemo>()

function hostIdArraysEqual(
  left: readonly ExecutionHostId[],
  right: readonly ExecutionHostId[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

function normalizeSessionHostIds(
  raw: readonly ExecutionHostId[] | undefined
): readonly ExecutionHostId[] {
  if (!raw || raw.length === 0) {
    return LOCAL_ONLY_HOST_IDS
  }
  const seen = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
  for (let i = 0; i < raw.length; i += 1) {
    seen.add(raw[i]!)
  }
  return seen.size === 1 ? LOCAL_ONLY_HOST_IDS : [...seen]
}

function resolveSessionHostIds(
  memo: StoreTwinMemo,
  raw: readonly ExecutionHostId[] | undefined
): { hostIds: readonly ExecutionHostId[]; changed: boolean } {
  if (!raw || raw.length === 0) {
    if (memo.hostIds === LOCAL_ONLY_HOST_IDS) {
      return { hostIds: memo.hostIds, changed: false }
    }
    memo.hostIds = LOCAL_ONLY_HOST_IDS
    return { hostIds: LOCAL_ONLY_HOST_IDS, changed: true }
  }
  // Store.getWorkspaceSessionHostIds() returns deduplicated hostIds starting with local.
  if (hostIdArraysEqual(memo.hostIds, raw)) {
    return { hostIds: memo.hostIds, changed: false }
  }
  const normalized = normalizeSessionHostIds(raw)
  if (hostIdArraysEqual(memo.hostIds, normalized)) {
    return { hostIds: memo.hostIds, changed: false }
  }
  memo.hostIds = normalized
  return { hostIds: normalized, changed: true }
}

function computeTwinHostFromHolds(
  hostIds: readonly ExecutionHostId[],
  holds: readonly boolean[],
  listed: readonly ExecutionHostId[]
): ExecutionHostId {
  const saved: ExecutionHostId[] = []
  for (let i = 0; i < hostIds.length; i += 1) {
    if (holds[i]) {
      saved.push(hostIds[i]!)
    }
  }
  return pickTwinRepoHostId(saved, listed)
}

export function resolveTwinRepoSessionHostIdCached(
  store: TwinRepoStore,
  repos: readonly TwinRepoHostRow[],
  repoId: string,
  worktreeId: string,
  cachedWorktrees: readonly CachedWorktreeHost[] | null
): ExecutionHostId | null {
  if (!isTwinRepo(repos, repoId)) {
    return null
  }
  const rawHostIds = store.getWorkspaceSessionHostIds?.()
  let memo = twinMemoByStore.get(store)
  let hostIds: readonly ExecutionHostId[]
  if (!memo) {
    hostIds = normalizeSessionHostIds(rawHostIds)
    memo = {
      hostIds,
      lastNonNullWorktrees: cachedWorktrees,
      byWorktreeId: new Map()
    }
    twinMemoByStore.set(store, memo)
  } else {
    const resolved = resolveSessionHostIds(memo, rawHostIds)
    hostIds = resolved.hostIds
    if (resolved.changed) {
      memo.byWorktreeId.clear()
    }
  }
  if (cachedWorktrees !== null) {
    if (memo.lastNonNullWorktrees !== null && memo.lastNonNullWorktrees !== cachedWorktrees) {
      memo.byWorktreeId.clear()
    }
    memo.lastNonNullWorktrees = cachedWorktrees
  }

  const existing = memo.byWorktreeId.get(worktreeId)
  if (existing && existing.hostIds === hostIds) {
    const cachedWorktreesChanged = existing.cachedWorktrees !== cachedWorktrees
    let holdsChanged = false
    for (let i = 0; i < hostIds.length; i += 1) {
      const session = store.getWorkspaceSession?.(hostIds[i]!)
      if (session !== existing.sessions[i]) {
        const holds = sessionHoldsWorktree(session, worktreeId)
        existing.sessions[i] = session
        if (holds !== existing.holds[i]) {
          existing.holds[i] = holds
          holdsChanged = true
        }
      }
    }
    if (!cachedWorktreesChanged && !holdsChanged) {
      return existing.result
    }
    existing.cachedWorktrees = cachedWorktrees
    existing.result = computeTwinHostFromHolds(
      hostIds,
      existing.holds,
      listedPartitionHostsForWorktree(cachedWorktrees, worktreeId)
    )
    return existing.result
  }

  if (memo.byWorktreeId.size >= MAX_MEMO_WORKTREES) {
    memo.byWorktreeId.clear()
  }
  const sessions: (WorkspaceSessionState | undefined)[] = []
  const holds: boolean[] = []
  for (let i = 0; i < hostIds.length; i += 1) {
    const session = store.getWorkspaceSession?.(hostIds[i]!)
    sessions.push(session)
    holds.push(sessionHoldsWorktree(session, worktreeId))
  }
  const result = computeTwinHostFromHolds(
    hostIds,
    holds,
    listedPartitionHostsForWorktree(cachedWorktrees, worktreeId)
  )
  memo.byWorktreeId.set(worktreeId, {
    cachedWorktrees,
    hostIds,
    sessions,
    holds,
    result
  })
  return result
}
