import type { AppState } from '../../types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity,
  resolveWorkspaceCleanupRemovalHostId
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  worktreeOwnerHostIds,
  worktreeOwnerMatchesHost
} from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import {
  browserTabBelongsToCandidate,
  matchTerminalTabToCandidate,
  openFileBelongsToCandidate,
  type HostMatchFn,
  type HostScopeContext,
  type HostScopedCleanupTerminalTab
} from './workspace-cleanup-surface-host-match'

type CandidateOwnerRecord = Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>

export type WorkspaceCleanupHostLocalContext = {
  hostId: ExecutionHostId
  isActive: boolean
  tabs: HostScopedCleanupTerminalTab[]
  openFiles: AppState['openFiles']
  browserTabs: AppState['browserTabsByWorktree'][string]
  viewed: AppState['workspaceCleanupViewedCandidates'][string] | null
}

export type WorkspaceCleanupLocalContextIndex = {
  openFilesByWorktreeId: Map<string, AppState['openFiles']>
  unifiedTabHostByWorktreeId: Map<string, Map<string, ExecutionHostId>>
  candidateHostsByWorktreeId: Map<string, Set<ExecutionHostId>>
  ownerHostsByWorktreeId: Map<string, ReadonlySet<ExecutionHostId>>
  activeWorktreeExecutionHostId: ExecutionHostId | null
  pairedWebHostId: ExecutionHostId | null
}

export function indexCleanupCandidateHosts(
  candidates: readonly WorkspaceCleanupCandidate[],
  candidateHostsByWorktreeId: Map<string, Set<ExecutionHostId>>,
  hostFor: typeof resolveWorkspaceCleanupRemovalHostId = resolveWorkspaceCleanupRemovalHostId
): void {
  for (const candidate of candidates) {
    const hosts = candidateHostsByWorktreeId.get(candidate.worktreeId) ?? new Set<ExecutionHostId>()
    const host = hostFor(candidate)
    if (host) {
      hosts.add(host)
    }
    candidateHostsByWorktreeId.set(candidate.worktreeId, hosts)
  }
}

export function buildWorkspaceCleanupLocalContextIndex(
  candidates: readonly WorkspaceCleanupCandidate[],
  state: AppState
): WorkspaceCleanupLocalContextIndex {
  const candidateHostsByWorktreeId = new Map<string, Set<ExecutionHostId>>()
  indexCleanupCandidateHosts(
    candidates,
    candidateHostsByWorktreeId,
    getWorkspaceCleanupCandidateHostId
  )

  const openFilesByWorktreeId = new Map<string, AppState['openFiles']>()
  for (const file of state.openFiles ?? []) {
    if (!candidateHostsByWorktreeId.has(file.worktreeId)) {
      continue
    }
    const files = openFilesByWorktreeId.get(file.worktreeId) ?? []
    files.push(file)
    openFilesByWorktreeId.set(file.worktreeId, files)
  }

  const unifiedTabHostByWorktreeId = new Map<string, Map<string, ExecutionHostId>>()
  for (const worktreeId of candidateHostsByWorktreeId.keys()) {
    const unifiedTabs = state.unifiedTabsByWorktree?.[worktreeId]
    if (!unifiedTabs?.length) {
      continue
    }
    const hostByEntityId = new Map<string, ExecutionHostId>()
    for (const tab of unifiedTabs) {
      if (tab.executionHostId) {
        hostByEntityId.set(tab.entityId, tab.executionHostId)
      }
    }
    if (hostByEntityId.size > 0) {
      unifiedTabHostByWorktreeId.set(worktreeId, hostByEntityId)
    }
  }

  const pairedWebEnvId = getPairedWebClientEnvironmentId(state)
  const pairedWebHostId = pairedWebEnvId ? toRuntimeExecutionHostId(pairedWebEnvId) : null
  const index: WorkspaceCleanupLocalContextIndex = {
    openFilesByWorktreeId,
    unifiedTabHostByWorktreeId,
    candidateHostsByWorktreeId,
    ownerHostsByWorktreeId: new Map(),
    activeWorktreeExecutionHostId: null,
    pairedWebHostId
  }
  index.activeWorktreeExecutionHostId = resolveActiveWorktreeExecutionHostId(state, index)
  return index
}

export function resolveWorkspaceCleanupCandidateLocalContext(
  candidate: WorkspaceCleanupCandidate,
  state: AppState,
  index: WorkspaceCleanupLocalContextIndex
): WorkspaceCleanupHostLocalContext {
  const { worktreeId } = candidate
  const hostId = getWorkspaceCleanupCandidateHostId(candidate)
  const owner = resolveCandidateOwnerRecord(state, candidate, hostId)
  const matchesHost: HostMatchFn = (evidenceHostId) =>
    worktreeOwnerMatchesHost(owner, evidenceHostId)
  const ownerHosts = getKnownOwnerHosts(state, worktreeId, index)
  let hasMultipleHosts = false
  let nonRuntimeHosts = 0
  for (const knownHost of ownerHosts) {
    if (!matchesHost(knownHost)) {
      hasMultipleHosts = true
    }
    if (parseExecutionHostId(knownHost)?.kind !== 'runtime') {
      nonRuntimeHosts += 1
    }
  }
  const hasMultipleNonRuntimeHosts = nonRuntimeHosts > 1
  const stampedHostByEntityId = index.unifiedTabHostByWorktreeId.get(worktreeId)
  const scope = (entityId: string): HostScopeContext => ({
    stampedHostId: stampedHostByEntityId?.get(entityId),
    hasMultipleHosts,
    hasMultipleNonRuntimeHosts,
    pairedWebHostId: index.pairedWebHostId
  })

  // Fail closed when activeWorktreeId is ambiguous across twins (activeWorktreeExecutionHostId === null).
  const isActive =
    state.activeWorktreeId === worktreeId &&
    (index.activeWorktreeExecutionHostId === null ||
      matchesHost(index.activeWorktreeExecutionHostId))

  const openFiles = (index.openFilesByWorktreeId.get(worktreeId) ?? []).filter((file) =>
    openFileBelongsToCandidate(file, hostId, matchesHost, scope(file.id))
  )
  const tabs: HostScopedCleanupTerminalTab[] = []
  for (const tab of state.tabsByWorktree?.[worktreeId] ?? []) {
    const matched = matchTerminalTabToCandidate(tab, state, hostId, matchesHost, scope(tab.id))
    if (matched) {
      tabs.push(matched)
    }
  }
  const browserTabs = (state.browserTabsByWorktree?.[worktreeId] ?? []).filter((workspace) =>
    browserTabBelongsToCandidate(workspace.id, state, hostId, matchesHost, scope(workspace.id))
  )
  const viewed =
    state.workspaceCleanupViewedCandidates?.[getWorkspaceCleanupCandidateIdentity(candidate)] ??
    null
  return { hostId, isActive, tabs, openFiles, browserTabs, viewed }
}

function resolveCandidateOwnerRecord(
  state: AppState,
  candidate: WorkspaceCleanupCandidate,
  candidateHostId: ExecutionHostId
): CandidateOwnerRecord {
  return (
    findIndexedWorktreeOwnerForHost(
      selectWorktreesByRepo(state),
      candidate.worktreeId,
      candidateHostId
    ) ??
    findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), candidate.worktreeId).find(
      (worktree) => worktreeOwnerMatchesHost(worktree, candidateHostId)
    ) ?? { repoId: candidate.repoId, hostId: candidateHostId }
  )
}

function getKnownOwnerHosts(
  state: AppState,
  worktreeId: string,
  index: WorkspaceCleanupLocalContextIndex
): ReadonlySet<ExecutionHostId> {
  const cached = index.ownerHostsByWorktreeId.get(worktreeId)
  if (cached) {
    return cached
  }
  const hosts = collectCleanupOwnerHosts(
    state,
    worktreeId,
    index.candidateHostsByWorktreeId.get(worktreeId)
  )
  index.ownerHostsByWorktreeId.set(worktreeId, hosts)
  return hosts
}

export function collectCleanupOwnerHosts(
  state: AppState,
  worktreeId: string,
  candidateHosts: Iterable<ExecutionHostId> | undefined
): ReadonlySet<ExecutionHostId> {
  const hosts = new Set(candidateHosts)
  for (const row of findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId)) {
    for (const host of worktreeOwnerHostIds(row)) {
      hosts.add(host)
    }
  }
  for (const row of findIndexedDetectedWorktrees(
    selectDetectedWorktreesByRepo(state),
    worktreeId
  )) {
    for (const host of worktreeOwnerHostIds(row)) {
      hosts.add(host)
    }
  }
  return hosts
}

function resolveActiveWorktreeExecutionHostId(
  state: AppState,
  index: WorkspaceCleanupLocalContextIndex
): ExecutionHostId | null {
  const activeId = state.activeWorktreeId
  if (!activeId) {
    return null
  }
  if (state.activeWorkspaceExecutionHostId) {
    return state.activeWorkspaceExecutionHostId
  }
  const catalogRows = [
    ...findIndexedWorktrees(selectWorktreesByRepo(state), activeId),
    ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), activeId)
  ]
  const ownerHosts = getKnownOwnerHosts(state, activeId, index)
  if (catalogRows.length > 0) {
    const first = catalogRows[0]
    const allSameOwner = [...ownerHosts].every((host) => worktreeOwnerMatchesHost(first, host))
    if (!allSameOwner) {
      return null
    }
    return getResolvedExecutionHostIdForWorktree(state, activeId) ?? worktreeOwnerHostIds(first)[0]
  }
  if (ownerHosts.size > 1) {
    return null
  }
  return (
    ownerHosts.values().next().value ??
    getResolvedExecutionHostIdForWorktree(state, activeId) ??
    index.pairedWebHostId ??
    LOCAL_EXECUTION_HOST_ID
  )
}
