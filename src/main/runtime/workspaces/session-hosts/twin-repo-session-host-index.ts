import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  isWorkspaceSessionRecord,
  type WorkspaceSessionRecord
} from '../../../../shared/workspace-session/workspace-session-host-records'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  pickPrimaryHostForClaims,
  sessionPartitionHostFor
} from '../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type CachedWorktreeHost = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>
export type TwinRepoHostRow = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>
export type TwinRepoStore = Pick<RuntimeStore, 'getWorkspaceSession' | 'getWorkspaceSessionHostIds'>

export const WORKTREE_KEYED_FIELDS: readonly (keyof WorkspaceSessionState)[] = Object.entries(
  WORKSPACE_SESSION_FIELD_OWNERSHIP
)
  .filter(
    (entry): entry is [keyof WorkspaceSessionState, 'worktreeKeyed'] => entry[1] === 'worktreeKeyed'
  )
  .map(([field]) => field)

const EMPTY_HOSTS: readonly ExecutionHostId[] = []

const twinRepoIdsByRepoList = new WeakMap<readonly TwinRepoHostRow[], ReadonlySet<string>>()
const listedHostsByCachedWorktrees = new WeakMap<
  readonly CachedWorktreeHost[],
  ReadonlyMap<string, readonly ExecutionHostId[]>
>()
const nonEmptyWorktreeRecordsBySession = new WeakMap<
  WorkspaceSessionState,
  readonly WorkspaceSessionRecord[]
>()

export function cachedWorktreeHostId(worktree: CachedWorktreeHost): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  return runtimeOwner
    ? toRuntimeExecutionHostId(runtimeOwner)
    : (parseExecutionHostId(worktree.hostId)?.id ?? null)
}

export function pickTwinRepoHostId(
  saved: readonly ExecutionHostId[],
  listed: readonly ExecutionHostId[]
): ExecutionHostId {
  if (saved.length > 0) {
    const savedPrimary = saved.length === 1 ? saved[0]! : pickPrimaryHostForClaims(saved)
    if (listed.length === 0 || listed.includes(savedPrimary)) {
      return savedPrimary
    }
  }
  if (listed.length > 1) {
    return pickPrimaryHostForClaims(listed)
  }
  if (listed.length === 1 && parseExecutionHostId(listed[0]!)?.kind === 'runtime') {
    return listed[0]!
  }
  return LOCAL_EXECUTION_HOST_ID
}

function hasAnyOwnKey(record: WorkspaceSessionRecord): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

function nonEmptyWorktreeRecords(
  session: WorkspaceSessionState
): readonly WorkspaceSessionRecord[] {
  let records = nonEmptyWorktreeRecordsBySession.get(session)
  if (!records) {
    const found: WorkspaceSessionRecord[] = []
    for (let i = 0; i < WORKTREE_KEYED_FIELDS.length; i += 1) {
      const record: unknown = session[WORKTREE_KEYED_FIELDS[i]!]
      if (isWorkspaceSessionRecord(record) && hasAnyOwnKey(record)) {
        found.push(record)
      }
    }
    records = found
    nonEmptyWorktreeRecordsBySession.set(session, records)
  }
  return records
}

export function sessionHoldsWorktree(
  session: WorkspaceSessionState | undefined,
  worktreeId: string
): boolean {
  if (!session) {
    return false
  }
  const records = nonEmptyWorktreeRecords(session)
  if (records.length === 0) {
    return false
  }
  const workspaceKey = worktreeWorkspaceKey(worktreeId)
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!
    if (Object.hasOwn(record, worktreeId) || Object.hasOwn(record, workspaceKey)) {
      return true
    }
  }
  return false
}

function indexTwinRepoIds(repos: readonly TwinRepoHostRow[]): ReadonlySet<string> {
  const firstPartitionHostByRepoId = new Map<string, ExecutionHostId>()
  const twinRepoIds = new Set<string>()
  for (let i = 0; i < repos.length; i += 1) {
    const repo = repos[i]!
    const repoId = repo.id
    if (twinRepoIds.has(repoId)) {
      continue
    }
    const partitionHost = sessionPartitionHostFor(getRepoExecutionHostId(repo))
    const first = firstPartitionHostByRepoId.get(repoId)
    if (first === undefined) {
      firstPartitionHostByRepoId.set(repoId, partitionHost)
    } else if (first !== partitionHost) {
      twinRepoIds.add(repoId)
    }
  }
  return twinRepoIds
}

export function isTwinRepo(repos: readonly TwinRepoHostRow[], repoId: string): boolean {
  if (repos.length < 2) {
    return false
  }
  if (repos.length === 2) {
    const first = repos[0]!
    const second = repos[1]!
    return (
      first.id === repoId &&
      second.id === repoId &&
      sessionPartitionHostFor(getRepoExecutionHostId(first)) !==
        sessionPartitionHostFor(getRepoExecutionHostId(second))
    )
  }
  let twinRepoIds = twinRepoIdsByRepoList.get(repos)
  if (!twinRepoIds) {
    twinRepoIds = indexTwinRepoIds(repos)
    twinRepoIdsByRepoList.set(repos, twinRepoIds)
  }
  return twinRepoIds.has(repoId)
}

function indexListedPartitionHosts(
  cachedWorktrees: readonly CachedWorktreeHost[]
): ReadonlyMap<string, readonly ExecutionHostId[]> {
  const byWorktreeId = new Map<string, ExecutionHostId[]>()
  for (let i = 0; i < cachedWorktrees.length; i += 1) {
    const worktree = cachedWorktrees[i]!
    const rawHostId = cachedWorktreeHostId(worktree)
    if (rawHostId === null) {
      continue
    }
    const partitionHost = sessionPartitionHostFor(rawHostId)
    const existing = byWorktreeId.get(worktree.id)
    if (!existing) {
      byWorktreeId.set(worktree.id, [partitionHost])
    } else if (!existing.includes(partitionHost)) {
      existing.push(partitionHost)
    }
  }
  return byWorktreeId
}

export function listedPartitionHostsForWorktree(
  cachedWorktrees: readonly CachedWorktreeHost[] | null,
  worktreeId: string
): readonly ExecutionHostId[] {
  if (!cachedWorktrees || cachedWorktrees.length === 0) {
    return EMPTY_HOSTS
  }
  let byWorktreeId = listedHostsByCachedWorktrees.get(cachedWorktrees)
  if (!byWorktreeId) {
    byWorktreeId = indexListedPartitionHosts(cachedWorktrees)
    listedHostsByCachedWorktrees.set(cachedWorktrees, byWorktreeId)
  }
  return byWorktreeId.get(worktreeId) ?? EMPTY_HOSTS
}
