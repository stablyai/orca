import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  annotateManagedOrcadExecutionHosts,
  indexExecutionHostsById,
  type ManagedOrcadEnvironmentSummary
} from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingModel
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  executionHostRouteId,
  isRelayedWslExecutionHostId
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getHostContextLabel } from '../../../../../../shared/worktree/row-display/host-context-labels'
import type { ExecutionHostRegistryEntry } from '../../../../../../shared/execution-host/execution-host-registry-entry'
import type { SshConnectionState } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getRenderRowKey } from '../listing/render-row'
import type { EphemeralVmLifecycleSlice } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'

export type ProjectHeaderHostContext = {
  hostId: ExecutionHostId
  label: string
  detail: string
  workspaceName?: string
  inHostSection?: boolean
}

// The same project key can appear under several host headers with different workspace names.
export function projectHeaderContextKey(row: Extract<HostSectionRow, { type: 'header' }>): string {
  return row.hostId ? getRenderRowKey(row) : row.key
}

function singleProjectWorkspaceId(
  rows: readonly HostSectionRow[],
  index: number,
  hostId: ExecutionHostId,
  canonicalHostId: (id: ExecutionHostId) => ExecutionHostId
): string | undefined {
  const row = rows[index]
  if (row.type !== 'header' || !row.repo || row.count !== 1) {
    return undefined
  }
  if (row.worktreeIds) {
    return row.worktreeIds.length === 1 ? row.worktreeIds[0] : undefined
  }
  if (row.hostWorktreeIds) {
    // SSH and its managed runtime can list the same workspace under both IDs.
    let workspaceId: string | undefined
    for (const [memberHostId, ids] of row.hostWorktreeIds) {
      if (canonicalHostId(memberHostId) !== hostId || !ids.length) {
        continue
      }
      if (ids.length !== 1 || (workspaceId !== undefined && workspaceId !== ids[0])) {
        return undefined
      }
      workspaceId = ids[0]
    }
    return workspaceId
  }
  // Expanded headers can leave membership on the item row, after any notices.
  for (let i = index + 1; i < rows.length; i++) {
    const item = rows[i]
    if (item.type === 'header' || item.type === 'host-header') {
      break
    }
    if (item.type === 'item') {
      const { worktree } = item
      return item.sectionKey === row.key &&
        (!worktree.hostId || canonicalHostId(worktree.hostId) === hostId)
        ? worktree.id
        : undefined
    }
  }
  return undefined
}

export function getProjectHeaderHostContexts(args: {
  rows: readonly HostSectionRow[]
  visibleProjectRepoIdsBySection?: ReadonlyMap<string, ReadonlySet<string>>
  hosts: readonly ExecutionHostRegistryEntry[]
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  sshConnectionStates?: ReadonlyMap<string, Pick<SshConnectionState, 'managedServer'>>
  repoMap: Map<string, Repo>
  projectGrouping?: ProjectGroupingModel
  ephemeralVmWorkspaceNames?: EphemeralVmLifecycleSlice['ephemeralVmWorkspaceNames']
}): ReadonlyMap<string, ProjectHeaderHostContext> {
  const hostRegistry = new Map(args.hosts.map((host) => [host.id, host]))
  annotateManagedOrcadExecutionHosts({
    hosts: hostRegistry,
    // Preserve authoritative aliases; feed options need owner configuration to fill them in.
    runtimeEnvironments: (args.runtimeEnvironments ?? []).filter((environment) => {
      const host = hostRegistry.get(toRuntimeExecutionHostId(environment.id))
      return !host?.mergedIntoHostId && !host?.aliasHostIds?.length
    }),
    sshConnectionStates: args.sshConnectionStates
  })
  const hostsById = indexExecutionHostsById([...hostRegistry.values()])
  // A relayed WSL route stays its own host here, though its row folds into the direct pairing's:
  // a project loaded through both routes keeps the label that tells them apart.
  const canonicalHostId = (hostId: ExecutionHostId): ExecutionHostId =>
    executionHostRouteId(hostsById, hostId)
  const hostOf = (hostId: ExecutionHostId) =>
    isRelayedWslExecutionHostId(hostId) ? hostRegistry.get(hostId) : hostsById.get(hostId)
  const projectIndex = buildProjectGroupingIndex(args.projectGrouping)
  const repoHostId = (repo: Repo): ExecutionHostId =>
    canonicalHostId(
      projectIndex?.setupByRepoId.get(repo.id)?.hostId ?? getRepoExecutionHostId(repo)
    )
  const hostsByProjectKey = new Map<string, Set<ExecutionHostId>>()
  for (const repo of args.repoMap.values()) {
    const key = getProjectGroupingForRepo(repo.id, args.repoMap, projectIndex).key
    const hostId = repoHostId(repo)
    const projectHosts = hostsByProjectKey.get(key) ?? new Set<ExecutionHostId>()
    projectHosts.add(hostId)
    hostsByProjectKey.set(key, projectHosts)
  }
  const candidates = new Map<string, ProjectHeaderHostContext>()
  const addCandidate = (
    key: string,
    index: number,
    ownerHostId: ExecutionHostId,
    inHostSection = false
  ): void => {
    const hostId = canonicalHostId(ownerHostId)
    const workspaceId = args.ephemeralVmWorkspaceNames?.size
      ? singleProjectWorkspaceId(args.rows, index, hostId, canonicalHostId)
      : undefined
    const workspaceName = workspaceId
      ? args.ephemeralVmWorkspaceNames?.get(composeWorktreeHostIdentity(ownerHostId, workspaceId))
      : undefined
    if (inHostSection && !workspaceName) {
      return
    }
    const host = hostOf(hostId)
    candidates.set(key, {
      hostId,
      ...(inHostSection ? { inHostSection } : {}),
      ...(workspaceName ? { workspaceName } : {}),
      label: host?.label ?? getHostContextLabel(hostId),
      detail: host?.detail ?? getHostContextLabel(hostId)
    })
  }
  const sectionLabels = new Map<string, string>()
  const hostsByLabel = new Map<string, Set<ExecutionHostId>>()
  let inHostSection = false
  for (const [index, row] of args.rows.entries()) {
    if (row.type === 'host-header') {
      if (!args.ephemeralVmWorkspaceNames?.size) {
        break
      }
      inHostSection = true
      continue
    }
    if (row.type !== 'header' || row.icon.kind !== 'project') {
      continue
    }
    const label = row.label
    if (!label) {
      continue
    }
    const key = projectHeaderContextKey(row)
    if (inHostSection) {
      // Host sections own separate copies of a shared project. They never need disambiguation.
      if (row.hostId && row.repo) {
        addCandidate(key, index, row.hostId, true)
      }
      continue
    }
    sectionLabels.set(key, label)
    const labelHosts = hostsByLabel.get(label) ?? new Set<ExecutionHostId>()
    hostsByLabel.set(label, labelHosts)
    let ownerHostId: ExecutionHostId
    if (row.repo) {
      const projectHosts = hostsByProjectKey.get(row.key)
      // Row hosts also catch a repo id registered on two machines, which repoMap holds only once;
      // aliases of one machine (SSH and runtime ids) still count once.
      const rowHosts = row.hostRepos
        ? new Set([...row.hostRepos.keys()].map(canonicalHostId))
        : undefined
      if ((rowHosts?.size ?? 0) > 1 || (projectHosts?.size ?? 0) > 1) {
        const visibleRepoIds = args.visibleProjectRepoIdsBySection?.get(row.key)
        const visibleProjectHosts = rowHosts
          ? rowHosts
          : visibleRepoIds
            ? [...visibleRepoIds].flatMap((repoId) => {
                const repo = args.repoMap.get(repoId)
                return repo ? [repoHostId(repo)] : []
              })
            : (projectHosts ?? [])
        for (const hostId of visibleProjectHosts) {
          labelHosts.add(hostId)
        }
        continue
      }
      // A host copy names its own host; repoMap's registration may be another host's twin.
      ownerHostId =
        row.hostId ??
        rowHosts?.values().next().value ??
        projectHosts?.values().next().value ??
        getRepoExecutionHostId(row.repo)
    } else if (
      row.projectGroup &&
      'createdFrom' in row.projectGroup &&
      row.projectGroup.createdFrom === 'folder-scan' &&
      row.projectGroup.parentPath
    ) {
      ownerHostId = getRepoExecutionHostId(row.projectGroup)
    } else {
      continue
    }
    const hostId = canonicalHostId(ownerHostId)
    labelHosts.add(hostId)
    addCandidate(key, index, ownerHostId)
  }
  // Recipe workspaces keep their machine label alongside the workspace title.
  return new Map(
    [...candidates].filter(
      ([key, context]) =>
        context.workspaceName || (hostsByLabel.get(sectionLabels.get(key)!)?.size ?? 0) > 1
    )
  )
}
