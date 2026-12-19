import type { AppState } from '@/store/types'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  DASHBOARD_MAX_LABEL_LENGTH,
  type DashboardCard,
  type DashboardCardHostKind,
  type DashboardCardWorkspaceKind
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export type ActiveDashboardWorkspace = {
  projectId: string
  projectName: string
  repo: AppState['repos'][number] | null
  repoIcon: RepoIcon | null
  worktree: AppState['worktreesByRepo'][string][number] & { parentWorktreeId?: string | null }
  workspaceKind: DashboardCardWorkspaceKind
  remoteHostKind: Extract<DashboardCardHostKind, 'ssh' | 'remote'> | null
  hostLabel?: string
}

/** Metadata-free reads use only repos/worktreesByRepo/folderWorkspaces/projectGroups; widen the bucket-count memo key whenever this ungated set grows. */
export type DashboardWorkspaceState = Pick<AppState, 'repos' | 'worktreesByRepo'> &
  Partial<
    Pick<
      AppState,
      'folderWorkspaces' | 'projectGroups' | 'runtimeEnvironments' | 'settings' | 'sshTargetLabels'
    >
  >

function buildHostLabelLookup(
  state: DashboardWorkspaceState
): ReadonlyMap<ExecutionHostId, string> {
  const labels = new Map<ExecutionHostId, string>()
  for (const [targetId, label] of state.sshTargetLabels ?? []) {
    labels.set(toSshExecutionHostId(targetId), label)
  }
  for (const environment of state.runtimeEnvironments ?? []) {
    labels.set(toRuntimeExecutionHostId(environment.id), environment.name)
  }
  for (const [hostId, label] of getHostDisplayLabelOverrides(state.settings)) {
    labels.set(hostId, label)
  }
  return labels
}

function remoteHostKind(
  connectionId: string | null | undefined,
  executionHostId: string | null | undefined
): ActiveDashboardWorkspace['remoteHostKind'] {
  if (connectionId || executionHostId?.startsWith('ssh:')) {
    return 'ssh'
  }
  return executionHostId && executionHostId !== 'local' ? 'remote' : null
}

export function collectActiveDashboardOwnerIds(state: DashboardWorkspaceState): Set<string> {
  const ownerIds = new Set<string>()
  const worktreesByRepo = selectWorktreesByRepo(state)
  if (worktreesByRepo) {
    for (const repo of state.repos ?? []) {
      const worktrees = worktreesByRepo[repo.id]
      if (!worktrees) {
        continue
      }
      for (const worktree of worktrees) {
        if (!worktree.isArchived) {
          ownerIds.add(worktree.id)
        }
      }
    }
  }
  for (const folderWorkspace of selectFolderWorkspaces(state) ?? []) {
    if (!folderWorkspace.isArchived) {
      ownerIds.add(folderWorkspaceKey(folderWorkspace.id))
    }
  }
  return ownerIds
}

export function collectActiveDashboardWorkspaces(
  state: DashboardWorkspaceState,
  includeMapMetadata = true
): ActiveDashboardWorkspace[] {
  const workspaces: ActiveDashboardWorkspace[] = []
  const seenWorkspaceIds = new Set<string>()
  let hostLabels: ReadonlyMap<ExecutionHostId, string> | null = null
  const resolveHostLabel = (executionHostId: ExecutionHostId): string | undefined => {
    const parsed = includeMapMetadata ? parseExecutionHostId(executionHostId) : null
    if (parsed?.kind !== 'ssh' && parsed?.kind !== 'runtime') {
      return undefined
    }
    hostLabels ??= buildHostLabelLookup(state)
    const label =
      hostLabels.get(executionHostId) ??
      (parsed.kind === 'ssh' ? parsed.targetId : parsed.environmentId)
    return sliceAtCodeUnitLimit(label, DASHBOARD_MAX_LABEL_LENGTH)
  }

  const worktreesByRepo = selectWorktreesByRepo(state)
  // Same-ID repo twins read one bucket while their cards' review lookups stay per repo entry, so
  // remember which twin lists each workspace and give the card to the twin owning the row's host.
  const twinReposByWorktreeId = new Map<string, { repo: Repo; hostId: ExecutionHostId }[]>()
  for (const repo of state.repos ?? []) {
    const hostId = getRepoExecutionHostId(repo)
    for (const worktree of worktreesByRepo?.[repo.id] ?? []) {
      const entries = twinReposByWorktreeId.get(worktree.id)
      if (entries) {
        entries.push({ repo, hostId })
      } else {
        twinReposByWorktreeId.set(worktree.id, [{ repo, hostId }])
      }
    }
  }
  const owningRepoFor = (repo: Repo, worktree: Worktree): Repo =>
    twinReposByWorktreeId
      .get(worktree.id)
      ?.find(
        (entry) =>
          entry.repo !== repo &&
          entry.hostId === (parseExecutionHostId(worktree.hostId)?.id ?? null)
      )?.repo ?? repo

  for (const repo of state.repos ?? []) {
    for (const worktree of worktreesByRepo?.[repo.id] ?? []) {
      if (worktree.isArchived || seenWorkspaceIds.has(worktree.id)) {
        continue
      }
      const ownerRepo = owningRepoFor(repo, worktree)
      const hostId = includeMapMetadata
        ? getWorktreeExecutionHostId(worktree, ownerRepo)
        : undefined
      seenWorkspaceIds.add(worktree.id)
      const workspaceHostLabel = hostId ? resolveHostLabel(hostId) : undefined
      workspaces.push({
        projectId: ownerRepo.id,
        projectName: ownerRepo.displayName,
        repo: ownerRepo,
        repoIcon: ownerRepo.repoIcon ?? null,
        worktree,
        workspaceKind: includeMapMetadata && isFolderRepo(ownerRepo) ? 'folder' : 'worktree',
        remoteHostKind: includeMapMetadata
          ? remoteHostKind(ownerRepo.connectionId, worktree.hostId ?? ownerRepo.executionHostId)
          : null,
        ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
      })
    }
  }

  const projectGroupsById = new Map(
    (state.projectGroups ?? []).map((projectGroup) => [projectGroup.id, projectGroup])
  )
  for (const folderWorkspace of state.folderWorkspaces ?? []) {
    const worktree = folderWorkspaceToWorktree(folderWorkspace)
    if (folderWorkspace.isArchived || seenWorkspaceIds.has(worktree.id)) {
      continue
    }
    const projectGroup = projectGroupsById.get(folderWorkspace.projectGroupId)
    const workspaceHostLabel = includeMapMetadata
      ? resolveHostLabel(getWorktreeExecutionHostId(worktree, undefined))
      : undefined
    workspaces.push({
      projectId: `folder-workspace:${folderWorkspace.projectGroupId}`,
      projectName: projectGroup?.name ?? folderWorkspace.name,
      repo: null,
      repoIcon: null,
      worktree,
      workspaceKind: 'folder',
      remoteHostKind: includeMapMetadata
        ? remoteHostKind(
            folderWorkspace.connectionId ?? projectGroup?.connectionId,
            worktree.hostId ?? projectGroup?.executionHostId
          )
        : null,
      ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
    })
  }
  return workspaces
}

export function dashboardCardHostKind(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null,
  terminalInput: DashboardCard['terminalInput'],
  clientPlatform: NodeJS.Platform
): DashboardCardHostKind {
  if (workspace.remoteHostKind) {
    return workspace.remoteHostKind
  }
  if (ptyId && parseAppSshPtyId(ptyId)) {
    return 'ssh'
  }
  if (ptyId && getRemoteRuntimePtyEnvironmentId(ptyId)) {
    return 'remote'
  }
  return clientPlatform === 'win32' && terminalInput?.hostPlatform === 'linux' ? 'wsl' : 'local'
}

export function dashboardCardMapWorkspaceMetadata(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null,
  terminalInput: DashboardCard['terminalInput'],
  clientPlatform: NodeJS.Platform
): {
  hostKind: DashboardCardHostKind
  executionHostId: ExecutionHostId
  workspaceKind: DashboardCardWorkspaceKind
  hostLabel?: string
} {
  return {
    hostKind: dashboardCardHostKind(workspace, ptyId, terminalInput, clientPlatform),
    executionHostId: getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined),
    workspaceKind: workspace.workspaceKind,
    ...(workspace.hostLabel ? { hostLabel: workspace.hostLabel } : {})
  }
}
