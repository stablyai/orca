import type {
  Automation,
  AutomationWorkspaceMode
} from '../../../../../shared/automations/automation-definition'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import { isCurrentDetectedWorktreeRefresh } from '@/store/slices/worktrees/listing/detected-worktree-refresh-admission'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import type { AutomationTargetAvailability } from '../hosts/automation-target-availability-types'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import type { AutomationCreateDestination } from './automation-create-destination'

export type AutomationWorkspaceRefreshStatus = 'idle' | 'loading' | 'loaded' | 'error'

export type AutomationWorkspaceStatus = 'present' | 'loading' | 'error' | 'confirmed-absent'

export type WorktreeCatalogConfirmationState = Pick<
  AppState,
  'worktreeCatalogAuthorityByRepoHost' | 'sshConnectionStates' | 'runtimeEnvironments'
>

/** Resolves the exact execution host to refresh when opening the automation editor. */
export function resolveAutomationEditWorktreeHostId(input: {
  automation: Pick<Automation, 'runContext' | 'executionTargetType' | 'executionTargetId'>
  destination: AutomationCreateDestination | null
}): ExecutionHostId | null {
  const { automation, destination } = input
  if (destination) {
    if (destination.authority.kind === 'runtime') {
      return toRuntimeExecutionHostId(destination.authority.environmentId)
    }
    if (destination.destination.selector.kind === 'ssh') {
      return toSshExecutionHostId(destination.destination.selector.targetId)
    }
    return LOCAL_EXECUTION_HOST_ID
  }
  const savedHost = parseExecutionHostId(automation.runContext?.hostId)
  if (savedHost) {
    return savedHost.id
  }
  if (automation.executionTargetType === 'ssh' && automation.executionTargetId.trim()) {
    return toSshExecutionHostId(automation.executionTargetId.trim())
  }
  if (automation.executionTargetType === 'local') {
    return LOCAL_EXECUTION_HOST_ID
  }
  return null
}

/** Host-qualified fetch options for edit-open refresh; null avoids falling back to global focus. */
export function automationEditWorktreeFetchOptions(input: {
  automation: Pick<Automation, 'runContext' | 'executionTargetType' | 'executionTargetId'>
  destination: AutomationCreateDestination | null
}): WorktreeFetchOptions | null {
  const executionHostId = resolveAutomationEditWorktreeHostId(input)
  return executionHostId ? { executionHostId } : null
}

export function automationWorkspaceRefreshKey(repoId: string, hostId: ExecutionHostId): string {
  return `${repoId}|${hostId}`
}

/** True only when the selected host has an admitted, current authoritative Git listing (empty included). */
export function hasConfirmedHostWorktreeListing(
  state: WorktreeCatalogConfirmationState,
  repoId: string,
  hostId: ExecutionHostId
): boolean {
  const authority =
    state.worktreeCatalogAuthorityByRepoHost[worktreeCatalogVersionKey(repoId, hostId)]
  if (!authority) {
    return false
  }
  if (!isCurrentDetectedWorktreeRefresh(state, authority)) {
    return false
  }
  if (authority.runtimeAuthority) {
    const env = state.runtimeEnvironments.find(
      (entry) => entry.id === authority.runtimeAuthority?.environmentId
    )
    const revision = env?.pairingRevision ?? env?.createdAt
    if (authority.pairingRevision !== revision) {
      return false
    }
  }
  return true
}

/** Host-qualified workspace status for the edit dialog: distinguishes loading/error from confirmed deletion. */
export function resolveAutomationWorkspaceStatus(input: {
  isEditing: boolean
  isBot: boolean
  workspaceMode: AutomationWorkspaceMode
  workspaceId: string
  projectId: string
  targetHostId: ExecutionHostId | null
  projectInHostCatalog: boolean
  worktrees: readonly Pick<Worktree, 'id'>[]
  folderWorkspaces: readonly Pick<FolderWorkspace, 'id'>[]
  refreshStatus: AutomationWorkspaceRefreshStatus
  catalogState: WorktreeCatalogConfirmationState
}): AutomationWorkspaceStatus {
  const {
    isEditing,
    isBot,
    workspaceMode,
    workspaceId,
    projectId,
    targetHostId,
    projectInHostCatalog,
    worktrees,
    folderWorkspaces,
    refreshStatus,
    catalogState
  } = input
  if (!isEditing || isBot || workspaceMode !== 'existing' || !workspaceId) {
    return 'present'
  }
  const parsedWorkspace = parseWorkspaceKey(workspaceId)
  if (parsedWorkspace?.type === 'folder') {
    if (folderWorkspaces.some((workspace) => workspace.id === parsedWorkspace.folderWorkspaceId)) {
      return 'present'
    }
    if (refreshStatus === 'error') {
      return 'error'
    }
    if (refreshStatus === 'loading') {
      return 'loading'
    }
    return 'confirmed-absent'
  }
  if (worktrees.some((worktree) => worktree.id === workspaceId)) {
    return 'present'
  }
  if (refreshStatus === 'error') {
    return 'error'
  }
  if (refreshStatus === 'loading') {
    return 'loading'
  }
  if (!projectId || !targetHostId || !projectInHostCatalog) {
    return 'loading'
  }
  const confirmed =
    refreshStatus === 'loaded' ||
    hasConfirmedHostWorktreeListing(catalogState, projectId, targetHostId)
  return confirmed ? 'confirmed-absent' : 'loading'
}

/** Confirms missing-workspace / missing-project badges and recovery CTAs only after the host listing loaded. */
export function resolveConfirmedMissingAutomationTarget(input: {
  automation: Pick<
    Automation,
    'workspaceId' | 'runContext' | 'executionTargetType' | 'executionTargetId'
  >
  availability: AutomationTargetAvailability | null
  repo: Repo | null | undefined
  catalogState: WorktreeCatalogConfirmationState
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
  failedAuthorityKeys?: ReadonlySet<string>
}): 'workspace' | 'project' | null {
  const {
    automation,
    availability,
    repo,
    catalogState,
    runtimeStatusByEnvironmentId,
    failedAuthorityKeys
  } = input
  if (!availability || availability.canRunNow) {
    return null
  }
  if (availability.reason === 'missing-workspace') {
    if (parseWorkspaceKey(automation.workspaceId ?? '')?.type === 'folder') {
      return 'workspace'
    }
    if (!repo) {
      return null
    }
    const hostId = getRepoExecutionHostId(repo)
    return hasConfirmedHostWorktreeListing(catalogState, repo.id, hostId) ? 'workspace' : null
  }
  if (availability.reason === 'missing-project') {
    const hostId = resolveAutomationEditWorktreeHostId({ automation, destination: null })
    const parsedHost = parseExecutionHostId(hostId)
    const authorityKey =
      parsedHost?.kind === 'runtime'
        ? automationAuthorityCatalogKey({
            kind: 'runtime',
            environmentId: parsedHost.environmentId
          })
        : automationAuthorityCatalogKey({ kind: 'desktop' })
    if (failedAuthorityKeys?.has(authorityKey)) {
      return null
    }
    if (parsedHost?.kind === 'runtime') {
      const status = runtimeStatusByEnvironmentId?.get(parsedHost.environmentId)?.status
      if (status?.graphStatus !== 'ready') {
        return null
      }
    }
    return 'project'
  }
  return null
}
