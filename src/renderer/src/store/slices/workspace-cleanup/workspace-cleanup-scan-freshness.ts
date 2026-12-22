import type { AppState } from '../../types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

/** Reopening Browse workspaces within this window reuses the last host-qualified fleet scan. */
export const WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS = 2 * 60 * 1000

export type WorkspaceCleanupFreshnessState = Pick<
  AppState,
  'workspaceCleanupScan' | 'workspaceCleanupError' | 'workspaceCleanupScanFleetSignature'
> &
  Partial<Pick<AppState, 'workspaceCleanupScanSettledAt' | 'runtimeStatusByEnvironmentId'>> & {
    repos?: readonly {
      id: string
      path: string
      kind?: 'git' | 'folder'
      connectionId?: string | null
      executionHostId?: ExecutionHostId | null
    }[]
    worktreesByRepo?: Record<
      string,
      readonly {
        id: string
        path: string
        hostId?: ExecutionHostId
        isPinned?: boolean
        locked?: boolean
        branch?: string
        head?: string
        displayName?: string
      }[]
    >
    detectedWorktreesByRepo?: Record<
      string,
      {
        worktrees?: readonly {
          id: string
          path: string
          hostId?: ExecutionHostId
          isPinned?: boolean
          locked?: boolean
          branch?: string
          head?: string
          displayName?: string
        }[]
      }
    >
    folderWorkspaces?: readonly {
      id: string
      folderPath: string
      connectionId?: string | null
      executionHostId?: ExecutionHostId | null
      isPinned?: boolean
    }[]
    runtimeEnvironments?: readonly { id: string; pairingRevision?: number }[]
    sshConnectionStates?: ReadonlyMap<string, { status: string; connectionGeneration?: number }>
  }

/** Structural fleet signature: changes on workspace creation/removal, rename, repo edits, or host state changes, not on view/focus. */
export function getWorkspaceCleanupFleetSignature(state: WorkspaceCleanupFreshnessState): string {
  const repos = state.repos ?? []
  const repoHostIdsByRepoId = new Map<string, Set<ExecutionHostId>>()
  const repoKeys: string[] = []
  for (const repo of repos) {
    const hostId = getRepoExecutionHostId(repo)
    repoKeys.push(`${repo.id}\0${hostId}\0${repo.path}\0${repo.kind ?? 'git'}`)
    const hosts = repoHostIdsByRepoId.get(repo.id) ?? new Set<ExecutionHostId>()
    hosts.add(hostId)
    repoHostIdsByRepoId.set(repo.id, hosts)
  }
  repoKeys.sort()

  const fallbackRepoHostId = (repoId: string): ExecutionHostId => {
    const hosts = repoHostIdsByRepoId.get(repoId)
    return hosts?.size === 1
      ? (hosts.values().next().value ?? LOCAL_EXECUTION_HOST_ID)
      : LOCAL_EXECUTION_HOST_ID
  }

  const worktreeKeySet = new Set<string>()
  const worktreesByRepo = selectWorktreesByRepo(state) ?? {}
  for (const [repoId, worktrees] of Object.entries(worktreesByRepo)) {
    const fallbackHost = fallbackRepoHostId(repoId)
    for (const worktree of worktrees ?? []) {
      const hostId = normalizeExecutionHostId(worktree.hostId) ?? fallbackHost
      worktreeKeySet.add(
        `${hostId}\0${repoId}\0${worktree.id}\0${worktree.path}\0${worktree.isPinned === true ? '1' : '0'}\0${worktree.locked === true ? '1' : '0'}\0${worktree.branch ?? ''}\0${worktree.head ?? ''}\0${worktree.displayName ?? ''}`
      )
    }
  }
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(state) ?? {}
  for (const [repoId, entry] of Object.entries(detectedWorktreesByRepo)) {
    const fallbackHost = fallbackRepoHostId(repoId)
    for (const worktree of entry?.worktrees ?? []) {
      const hostId = normalizeExecutionHostId(worktree.hostId) ?? fallbackHost
      worktreeKeySet.add(
        `${hostId}\0${repoId}\0${worktree.id}\0${worktree.path}\0${worktree.isPinned === true ? '1' : '0'}\0${worktree.locked === true ? '1' : '0'}\0${worktree.branch ?? ''}\0${worktree.head ?? ''}\0${worktree.displayName ?? ''}`
      )
    }
  }
  const worktreeKeys = [...worktreeKeySet].sort()

  const folderKeys = (selectFolderWorkspaces(state) ?? [])
    .map((folder) => {
      const hostId =
        normalizeExecutionHostId(folder.executionHostId) ??
        (folder.connectionId?.trim()
          ? toSshExecutionHostId(folder.connectionId.trim())
          : LOCAL_EXECUTION_HOST_ID)
      return `${hostId}\0${folder.id}\0${folder.folderPath}\0${folder.isPinned === true ? '1' : '0'}`
    })
    .sort()

  const runtimeStatuses = state.runtimeStatusByEnvironmentId
  const runtimeKeys = (state.runtimeEnvironments ?? [])
    .map((env) => {
      const status = runtimeStatuses?.get(env.id)
      const snapshot = status?.snapshot
      return [
        env.id,
        env.pairingRevision ?? '',
        snapshot?.verification ?? (status?.status ? 'verified' : 'unknown'),
        snapshot?.transport ?? 'unknown',
        snapshot?.retired ? '1' : '0',
        status?.connectionGeneration ?? ''
      ].join('\0')
    })
    .sort()

  const sshKeys: string[] = []
  if (state.sshConnectionStates) {
    for (const [targetId, conn] of state.sshConnectionStates) {
      sshKeys.push(`${targetId}\0${conn.status}\0${conn.connectionGeneration ?? ''}`)
    }
    sshKeys.sort()
  }

  return JSON.stringify([repoKeys, worktreeKeys, folderKeys, runtimeKeys, sshKeys])
}

export function canReuseWorkspaceCleanupScan(
  state: WorkspaceCleanupFreshnessState,
  now = Date.now()
): boolean {
  const scan = state.workspaceCleanupScan
  if (scan === null || state.workspaceCleanupError !== null || scan.errors.length > 0) {
    return false
  }
  if (state.workspaceCleanupScanFleetSignature === null) {
    return false
  }
  const settledAt = state.workspaceCleanupScanSettledAt ?? scan.scannedAt
  const ageMs = now - settledAt
  if (ageMs < 0 || ageMs >= WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS) {
    return false
  }
  return state.workspaceCleanupScanFleetSignature === getWorkspaceCleanupFleetSignature(state)
}
