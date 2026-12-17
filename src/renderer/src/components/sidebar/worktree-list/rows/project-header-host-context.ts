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

export type ProjectHeaderHostContext = {
  hostId: ExecutionHostId
  label: string
  detail: string
}

export type ProjectHeaderHostSummaryEntry = ProjectHeaderHostContext & {
  count: number
}

export type ProjectHeaderHostSummary = {
  hosts: readonly ProjectHeaderHostSummaryEntry[]
  total: number
}

function createHostContextLookup(args: {
  hosts: readonly ExecutionHostRegistryEntry[]
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  sshConnectionStates?: ReadonlyMap<string, Pick<SshConnectionState, 'managedServer'>>
}) {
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
  return { hostRegistry, hostsById, canonicalHostId, hostOf }
}

export function getProjectHeaderHostContexts(args: {
  rows: readonly HostSectionRow[]
  visibleProjectRepoIdsBySection?: ReadonlyMap<string, ReadonlySet<string>>
  hosts: readonly ExecutionHostRegistryEntry[]
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  sshConnectionStates?: ReadonlyMap<string, Pick<SshConnectionState, 'managedServer'>>
  repoMap: Map<string, Repo>
  projectGrouping?: ProjectGroupingModel
}): ReadonlyMap<string, ProjectHeaderHostContext> {
  const { canonicalHostId, hostOf } = createHostContextLookup(args)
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
  const sectionLabels = new Map<string, string>()
  const hostsByLabel = new Map<string, Set<ExecutionHostId>>()
  for (const row of args.rows) {
    if (row.type === 'host-header') {
      break
    }
    if (row.type !== 'header' || row.icon.kind !== 'project') {
      continue
    }
    const label = row.label
    if (!label) {
      continue
    }
    sectionLabels.set(row.key, label)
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
    const host = hostOf(hostId)
    candidates.set(row.key, {
      hostId,
      label: host?.label ?? getHostContextLabel(hostId),
      detail: host?.detail ?? getHostContextLabel(hostId)
    })
  }
  // Only colliding names across machines need a host label.
  return new Map(
    [...candidates].filter(([key]) => (hostsByLabel.get(sectionLabels.get(key)!)?.size ?? 0) > 1)
  )
}

/** Host distribution for project-first headers spanning several hosts. */
export function getProjectHeaderHostSummaries(args: {
  rows: readonly HostSectionRow[]
  hosts: readonly ExecutionHostRegistryEntry[]
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  sshConnectionStates?: ReadonlyMap<string, Pick<SshConnectionState, 'managedServer'>>
}): ReadonlyMap<string, ProjectHeaderHostSummary> {
  const { canonicalHostId, hostOf } = createHostContextLookup(args)
  const orderByHostId = new Map<ExecutionHostId, number>()
  for (let i = 0; i < args.hosts.length; i += 1) {
    orderByHostId.set(canonicalHostId(args.hosts[i].id), i)
  }
  const summaries = new Map<string, ProjectHeaderHostSummary>()
  for (const row of args.rows) {
    if (row.type === 'host-header') {
      break
    }
    if (row.type !== 'header' || row.icon.kind !== 'project' || !row.repo) {
      continue
    }
    const hostIds = new Set<ExecutionHostId>()
    for (const hostId of row.hostWorktreeCounts?.keys() ?? []) {
      hostIds.add(hostId)
    }
    for (const hostId of row.hostWorktreeIds?.keys() ?? []) {
      hostIds.add(hostId)
    }
    for (const hostId of row.hostRepos?.keys() ?? []) {
      hostIds.add(hostId)
    }
    if (hostIds.size <= 1) {
      continue
    }
    const byHost = new Map<ExecutionHostId, ProjectHeaderHostSummaryEntry>()
    for (const rawHostId of hostIds) {
      const hostId = canonicalHostId(rawHostId)
      const count =
        row.hostWorktreeCounts?.get(rawHostId) ?? row.hostWorktreeIds?.get(rawHostId)?.length ?? 0
      const existing = byHost.get(hostId)
      if (existing) {
        existing.count += count
        continue
      }
      const host = hostOf(hostId)
      const label = host?.label ?? getHostContextLabel(hostId)
      byHost.set(hostId, {
        hostId,
        label,
        detail: host?.detail ?? label,
        count
      })
    }
    if (byHost.size <= 1) {
      continue
    }
    const hosts = [...byHost.values()].sort(
      (a, b) =>
        (orderByHostId.get(a.hostId) ?? Number.MAX_SAFE_INTEGER) -
        (orderByHostId.get(b.hostId) ?? Number.MAX_SAFE_INTEGER)
    )
    summaries.set(row.key, {
      hosts,
      total: hosts.reduce((total, host) => total + host.count, 0)
    })
  }
  return summaries
}
