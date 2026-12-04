import type {
  Automation,
  AutomationWorkspaceMode
} from '../../../../../shared/automations/automation-definition'
import { getAutomationRunRepoId } from '../../../../../shared/automations/history/automation-run-identity'
import type { StableAutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import type { AppState } from '@/store/types'
import {
  workspaceCatalogConfirmsAbsence,
  type WorkspaceCatalogAbsenceState
} from '@/store/workspaces/catalog/workspace-catalog-absence'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import type { AutomationTargetAvailability } from '../hosts/automation-target-availability-types'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import type { AutomationCreateDestination } from './automation-create-destination'

export type AutomationWorkspaceRefreshStatus = 'idle' | 'loading' | 'error'

export type AutomationWorkspaceStatus =
  | 'present'
  | 'loading'
  | 'error'
  | 'unknown'
  | 'confirmed-absent'

export type AutomationTargetAbsenceStatus =
  | { kind: 'available' }
  | { kind: 'confirmed-absent'; target: 'workspace' | 'project' }
  | { kind: 'loading' }
  | { kind: 'disconnected' }
  | { kind: 'failed' }
  | { kind: 'unknown' }

export type WorktreeCatalogConfirmationState = WorkspaceCatalogAbsenceState &
  Pick<AppState, 'repoCatalogByHost'>

function repoCatalogConfirmsAbsence(
  state: WorktreeCatalogConfirmationState,
  hostId: ExecutionHostId | null
): boolean {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  const catalog = target && state.repoCatalogByHost[getRuntimeTargetHostId(target)]
  return Boolean(catalog && isHostCatalogIdentityCurrent(state, catalog))
}

export type AutomationTargetAbsenceContext = {
  catalogState: WorktreeCatalogConfirmationState
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
  failedAuthorityKeys?: ReadonlySet<string>
  startupWorktreeRefreshCompleted?: boolean
  isLoadingList?: boolean
}

function isNestedSshOnPairedRuntime(input: {
  automation: Pick<Automation, 'runContext' | 'executionTargetType' | 'executionTargetId'>
  repo?: Repo | null
}): boolean {
  const { automation, repo } = input
  const savedHost = parseExecutionHostId(automation.runContext?.hostId)
  return (
    savedHost?.kind === 'ssh' ||
    (automation.executionTargetType === 'ssh' && Boolean(automation.executionTargetId.trim())) ||
    Boolean(repo?.connectionId?.trim())
  )
}

/** Resolves the exact execution host to refresh when opening the automation editor. */
export function resolveAutomationEditWorktreeHostId(input: {
  automation: Pick<Automation, 'runContext' | 'executionTargetType' | 'executionTargetId'>
  destination: AutomationCreateDestination | null
  authority?: StableAutomationAuthorityRef | null
}): ExecutionHostId | null {
  const { automation, destination, authority } = input
  if (destination) {
    if (destination.authority.kind === 'runtime') {
      return toRuntimeExecutionHostId(destination.authority.environmentId)
    }
    if (destination.destination.selector.kind === 'ssh') {
      return toSshExecutionHostId(destination.destination.selector.targetId)
    }
    return LOCAL_EXECUTION_HOST_ID
  }
  if (authority?.kind === 'runtime') {
    return toRuntimeExecutionHostId(authority.environmentId)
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
  authority?: StableAutomationAuthorityRef | null
}): WorktreeFetchOptions | null {
  const executionHostId = resolveAutomationEditWorktreeHostId(input)
  return executionHostId ? { executionHostId } : null
}

export function automationWorkspaceRefreshKey(repoId: string, hostId: ExecutionHostId): string {
  return `${repoId}|${hostId}`
}

/** Resolves the repo ID and host-qualified fetch options for edit-open refresh, matching the draft. */
export function resolveAutomationEditWorktreeRefreshPlan(input: {
  automation: Pick<
    Automation,
    'bot' | 'projectId' | 'workspaceId' | 'runContext' | 'executionTargetType' | 'executionTargetId'
  >
  destination: AutomationCreateDestination | null
  authority?: StableAutomationAuthorityRef | null
  repos: readonly Repo[]
}): { repoId: string; fetchOptions: WorktreeFetchOptions; refreshKey: string } | null {
  const { automation, destination, authority, repos } = input
  if (automation.bot) {
    return null
  }
  const repoId = getAutomationRunRepoId(automation)
  if (!repoId || parseWorkspaceKey(automation.workspaceId ?? '')?.type === 'folder') {
    return null
  }
  const fetchOptions = automationEditWorktreeFetchOptions({ automation, destination, authority })
  if (!fetchOptions?.executionHostId) {
    return null
  }
  if (findIndexedRepoOwnerForHost(repos, repoId, fetchOptions.executionHostId) === null) {
    return null
  }
  return {
    repoId,
    fetchOptions,
    refreshKey: automationWorkspaceRefreshKey(repoId, fetchOptions.executionHostId)
  }
}

/**
 * Host-qualified workspace status for the edit dialog.
 * Delegates absence proof to canonical `workspaceCatalogConfirmsAbsence` so fallback listings,
 * host-generation changes, and hidden detected worktrees never claim deletion.
 */
export function resolveAutomationWorkspaceStatus(input: {
  isEditing: boolean
  isBot: boolean
  workspaceMode: AutomationWorkspaceMode
  workspaceId: string
  projectId: string
  targetHostId: ExecutionHostId | null
  projectInHostCatalog: boolean
  worktrees: readonly Pick<Worktree, 'id'>[]
  folderWorkspaces: readonly FolderWorkspace[]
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
    if (!targetHostId) {
      return 'unknown'
    }
    if (
      folderWorkspaces.some(
        (workspace) =>
          workspace.id === parsedWorkspace.folderWorkspaceId &&
          getFolderWorkspaceHostId(workspace, catalogState.projectGroups) === targetHostId
      )
    ) {
      return 'present'
    }
    return workspaceCatalogConfirmsAbsence(catalogState, workspaceId, targetHostId)
      ? 'confirmed-absent'
      : 'unknown'
  }
  if (worktrees.some((worktree) => worktree.id === workspaceId)) {
    return 'present'
  }
  // Recognize an absent project before surfacing a worktree refresh error for it.
  if (!projectId || !targetHostId || !projectInHostCatalog) {
    return 'unknown'
  }
  if (refreshStatus === 'error') {
    return 'error'
  }
  if (refreshStatus === 'loading') {
    return 'loading'
  }
  return workspaceCatalogConfirmsAbsence(catalogState, workspaceId, targetHostId)
    ? 'confirmed-absent'
    : 'unknown'
}

/**
 * One shared target-absence status used by both list and detail views.
 * Never reports 'loading' unless a refresh or connection is actively in flight, and only reports
 * 'confirmed-absent' when the selected host's current, generation-matched catalog proves absence.
 */
export function resolveAutomationTargetAbsenceStatus(input: {
  automation: Pick<
    Automation,
    'workspaceId' | 'runContext' | 'executionTargetType' | 'executionTargetId'
  >
  availability: AutomationTargetAvailability | null
  repo: Repo | null | undefined
  authority?: StableAutomationAuthorityRef | null
  context: AutomationTargetAbsenceContext
}): AutomationTargetAbsenceStatus {
  const { automation, availability, repo, authority, context } = input
  const {
    catalogState,
    runtimeStatusByEnvironmentId,
    failedAuthorityKeys,
    startupWorktreeRefreshCompleted = true,
    isLoadingList = false
  } = context
  if (!availability || availability.canRunNow) {
    return { kind: 'available' }
  }
  if (availability.reason !== 'missing-workspace' && availability.reason !== 'missing-project') {
    return { kind: 'available' }
  }
  const runtimeAuthorityEnvId = authority?.kind === 'runtime' ? authority.environmentId : null
  const hostId = runtimeAuthorityEnvId
    ? toRuntimeExecutionHostId(runtimeAuthorityEnvId)
    : repo
      ? getRepoExecutionHostId(repo)
      : resolveAutomationEditWorktreeHostId({ automation, destination: null, authority })
  const parsedHost = parseExecutionHostId(hostId)
  const runtimeEnvId =
    runtimeAuthorityEnvId ?? (parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null)
  const authorityKey = runtimeEnvId
    ? automationAuthorityCatalogKey({ kind: 'runtime', environmentId: runtimeEnvId })
    : automationAuthorityCatalogKey({ kind: 'desktop' })
  if (failedAuthorityKeys?.has(authorityKey)) {
    return { kind: 'failed' }
  }
  if (runtimeEnvId) {
    const entry = runtimeStatusByEnvironmentId?.get(runtimeEnvId)
    if (!entry) {
      return isLoadingList ? { kind: 'loading' } : { kind: 'unknown' }
    }
    if (entry.snapshot?.verification === 'checking' || entry.snapshot?.transport === 'connecting') {
      return { kind: 'loading' }
    }
    if (!entry.status || entry.status.graphStatus !== 'ready') {
      return { kind: 'disconnected' }
    }
    // Nested SSH on a paired runtime has no clean client-side absence proof.
    if (isNestedSshOnPairedRuntime({ automation, repo })) {
      return { kind: 'unknown' }
    }
  } else if (parsedHost?.kind === 'ssh') {
    const sshStatus =
      catalogState.sshConnectionStates.get(parsedHost.targetId)?.status ?? 'disconnected'
    if (
      sshStatus === 'connecting' ||
      sshStatus === 'deploying-relay' ||
      sshStatus === 'reconnecting'
    ) {
      return { kind: 'loading' }
    }
    if (sshStatus !== 'connected') {
      return { kind: 'disconnected' }
    }
  }

  if (availability.reason === 'missing-project') {
    if (!repo && repoCatalogConfirmsAbsence(catalogState, hostId)) {
      return { kind: 'confirmed-absent', target: 'project' }
    }
    return isLoadingList || !startupWorktreeRefreshCompleted
      ? { kind: 'loading' }
      : { kind: 'unknown' }
  }

  if (hostId && automation.workspaceId) {
    if (workspaceCatalogConfirmsAbsence(catalogState, automation.workspaceId, hostId)) {
      return { kind: 'confirmed-absent', target: 'workspace' }
    }
  }
  return !startupWorktreeRefreshCompleted ? { kind: 'loading' } : { kind: 'unknown' }
}
