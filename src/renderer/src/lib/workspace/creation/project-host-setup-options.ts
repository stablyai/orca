import {
  getExecutionHostLabel,
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { getHostHealthUnavailableDetail } from './project-host-health-detail'
import { getNeedsSetupDetail } from './project-host-needs-setup-detail'
import { isHostLocalProjectId } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import { isEphemeralVmRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isMergedAwayExecutionHost } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo, RepoKind } from '../../../../../shared/repository/repo-types'
import { getRepoKind } from '../../../../../shared/repository/repo-kind'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import {
  dedupeReadySetupRows,
  isSeparateProjectSetup,
  type SelectedProjectHostSetup
} from './project-host-setup-row-dedupe'
import {
  normalizeProjectGroupingSettings,
  type ProjectGroupingSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'

export type ProjectHostSetupSelection = { id: string; hostId: ExecutionHostId }

export type ProjectHostSetupOption =
  | {
      id: string
      kind: 'ready'
      projectId: string
      hostId: ExecutionHostId
      repoId: string
      label: string
      detail: string
      path: string
      /** Same-checkout setups on this machine's other host id that this row stands for. */
      aliasSetups?: readonly ProjectHostSetupSelection[]
    }
  | {
      id: string
      kind: 'needs-setup'
      projectId: string
      hostId: ExecutionHostId
      label: string
      detail: string
      isAvailable: boolean
      // Only connection errors warrant alarm; dormant disconnected hosts are not broken.
      attention: boolean
      // Available pathless hosts can set up in place; connecting/in-progress/unsupported hosts need another step.
      canSetLocation: boolean
      connectAction?: { kind: 'ssh'; targetId: string } | { kind: 'runtime'; environmentId: string }
    }

export type ReadyProjectHostSetupOption = Extract<ProjectHostSetupOption, { kind: 'ready' }>

export type NeedsSetupProjectHostOption = Extract<ProjectHostSetupOption, { kind: 'needs-setup' }>

export function getProjectHostSetupSelectionKey(
  option: Pick<ProjectHostSetupOption, 'id' | 'hostId'>
): string {
  return JSON.stringify([option.id, option.hostId])
}

type BuildProjectHostSetupOptionsInput = {
  projectId: string | null
  projectHostSetups: readonly ProjectHostSetup[]
  eligibleRepos: readonly Repo[]
  hosts: readonly ExecutionHostRegistryEntry[]
  /** Shown as its host's row when that host has several checkouts of the project. */
  selectedSetup?: SelectedProjectHostSetup | null
  groupingSettings?: ProjectGroupingSettings
}

type BuildNeedsSetupOptionsInput = {
  projectId: string
  hostLocalKind: RepoKind | null
  hosts: readonly ExecutionHostRegistryEntry[]
  readySetupByHost: ReadonlyMap<ExecutionHostId, ReadyProjectHostSetupOption>
  pendingSetupByHost: ReadonlyMap<ExecutionHostId, ProjectHostSetup>
}

export function buildProjectHostSetupOptions(
  input: BuildProjectHostSetupOptionsInput
): ProjectHostSetupOption[] {
  const { projectId, projectHostSetups, hosts } = input
  if (!projectId) {
    return []
  }
  const normalizedGroupingSettings = normalizeProjectGroupingSettings(input.groupingSettings)
  const { options: readyOptions, selectedGroup } = buildReadySetupOptions(
    input,
    projectId,
    normalizedGroupingSettings
  )
  if (selectedGroup === 'separate') {
    return readyOptions.sort((a, b) => compareProjectHostSetupOptions(a, b))
  }
  const readySetupByHost = new Map(readyOptions.map((option) => [option.hostId, option]))
  const pendingSetupByHost = getPendingSetupByHost(
    projectId,
    projectHostSetups,
    selectedGroup === 'combined' ? normalizedGroupingSettings : undefined
  )
  return [
    ...readyOptions,
    ...buildNeedsSetupOptions({
      projectId,
      hostLocalKind: getHostLocalProjectKind(projectId, projectHostSetups),
      hosts,
      readySetupByHost,
      pendingSetupByHost
    })
  ].sort((a, b) => compareProjectHostSetupOptions(a, b))
}

function getHostLocalProjectKind(
  projectId: string,
  projectHostSetups: readonly ProjectHostSetup[]
): RepoKind | null {
  if (!isHostLocalProjectId(projectId)) {
    return null
  }
  const setup = projectHostSetups.find((candidate) => candidate.projectId === projectId)
  return setup ? getRepoKind(setup) : 'git'
}

function getPendingSetupByHost(
  projectId: string,
  projectHostSetups: readonly ProjectHostSetup[],
  excludeSeparateWithSettings?: ProjectGroupingSettings
): Map<ExecutionHostId, ProjectHostSetup> {
  const setups = new Map<ExecutionHostId, ProjectHostSetup>()
  for (const setup of projectHostSetups) {
    if (
      setup.projectId !== projectId ||
      setup.setupState === 'ready' ||
      isSeparateProjectSetup(setup, excludeSeparateWithSettings)
    ) {
      continue
    }
    if (!setups.has(setup.hostId)) {
      setups.set(setup.hostId, setup)
    }
  }
  return setups
}

function buildReadySetupOptions(
  { projectHostSetups, eligibleRepos, hosts, selectedSetup }: BuildProjectHostSetupOptionsInput,
  projectId: string,
  groupingSettings: ProjectGroupingSettings | undefined
) {
  const eligibleRepoIds = new Set(eligibleRepos.map((repo) => repo.id))
  const hostById = new Map(hosts.map((host) => [host.id, host]))
  const readySetups = projectHostSetups.filter((setup) => {
    const host = hostById.get(setup.hostId)
    return (
      setup.projectId === projectId &&
      setup.setupState === 'ready' &&
      eligibleRepoIds.has(setup.repoId) &&
      Boolean(host) &&
      !isEphemeralVmProjectHost(host) &&
      !isRuntimeOwnedSshSetupHost(setup.hostId)
    )
  })
  const options = readySetups.map((setup) => {
    const host = hostById.get(setup.hostId)
    return {
      id: setup.id,
      kind: 'ready' as const,
      projectId: setup.projectId,
      hostId: setup.hostId,
      repoId: setup.repoId,
      label: host ? translateHostDisplayLabel(host) : getExecutionHostLabel(setup.hostId),
      detail: setup.displayName,
      path: setup.path
    }
  })
  return dedupeReadySetupRows({
    options,
    setups: readySetups,
    hostById,
    getRowKey: getProjectHostSetupSelectionKey,
    selected: selectedSetup,
    groupingSettings
  })
}

function buildNeedsSetupOptions({
  projectId,
  hostLocalKind,
  hosts,
  readySetupByHost,
  pendingSetupByHost
}: BuildNeedsSetupOptionsInput): NeedsSetupProjectHostOption[] {
  return hosts
    .filter(
      (host) =>
        !readySetupByHost.has(host.id) &&
        !isEphemeralVmProjectHost(host) &&
        !isRuntimeOwnedSshSetupHost(host.id) &&
        !isMergedAwayExecutionHost(host) &&
        // Why: a machine whose other id already holds the project shows that ready row only.
        !host.aliasHostIds?.some((aliasHostId) => readySetupByHost.has(aliasHostId))
    )
    .map((host) => {
      const pendingSetup = pendingSetupByHost.get(host.id)
      // Disconnected hosts cannot confirm setup/capabilities; connection state takes precedence.
      const unavailableDetail =
        getHostHealthUnavailableDetail(host.health) ?? getHostSetupUnavailableDetail(host)
      const isAvailable = unavailableDetail === null
      const connectAction = getHostConnectAction(host)
      return {
        id: `needs-setup:${host.id}`,
        kind: 'needs-setup' as const,
        projectId,
        hostId: host.id,
        label: host.label ? translateHostDisplayLabel(host) : getExecutionHostLabel(host.id),
        detail: unavailableDetail ?? getNeedsSetupDetail(hostLocalKind, pendingSetup),
        isAvailable,
        attention: host.health === 'error',
        canSetLocation: canSetProjectLocation(hostLocalKind !== null, isAvailable, pendingSetup),
        ...(connectAction ? { connectAction } : {})
      }
    })
}

export function isEphemeralVmProjectHost(host: ExecutionHostRegistryEntry | undefined): boolean {
  return host?.kind === 'runtime' && isEphemeralVmRuntimeEnvironment(host)
}

// Runtime-owned ephemeral SSH setups lack host-registry rows; check raw hostId to keep them out of run targets.
function isRuntimeOwnedSshSetupHost(hostId: ExecutionHostId): boolean {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'ssh' && isRuntimeOwnedSshTargetId(parsed.targetId)
}

export function getHostSetupUnavailableDetail(
  host: ExecutionHostRegistryEntry,
  t: Translate = translate
): string | null {
  if (host.health === 'blocked') {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupBlockedVersion',
      'Orca server version is incompatible'
    )
  }
  if (host.kind !== 'runtime') {
    return null
  }
  if (!host.capabilities) {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupCheckingCapability',
      'Checking host capabilities'
    )
  }
  if (
    !host.capabilities.includes(PROJECT_HOST_SETUP_RUNTIME_CAPABILITY) ||
    !host.capabilities.includes(WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY)
  ) {
    return t(
      'auto.components.settings.RepositoryPane.hostSetupMissingCapability',
      'Update Orca on this host to set up projects'
    )
  }
  return null
}

function canSetProjectLocation(
  isHostLocal: boolean,
  isAvailable: boolean,
  pendingSetup: ProjectHostSetup | undefined
): boolean {
  // Cross-host setup links project identity; host-local repo:<id> has no match, so show status instead of a guaranteed error button.
  if (!isAvailable || isHostLocal) {
    return false
  }
  if (!pendingSetup) {
    return true
  }
  return pendingSetup.setupState === 'not-set-up' || pendingSetup.setupState === 'error'
}

function getHostConnectAction(
  host: ExecutionHostRegistryEntry
): NeedsSetupProjectHostOption['connectAction'] | undefined {
  if (host.health !== 'disconnected' && host.health !== 'error') {
    return undefined
  }
  const parsed = parseExecutionHostId(host.id)
  if (parsed?.kind === 'ssh') {
    return { kind: 'ssh', targetId: parsed.targetId }
  }
  if (parsed?.kind === 'runtime') {
    return { kind: 'runtime', environmentId: parsed.environmentId }
  }
  return undefined
}

function compareProjectHostSetupOptions(
  a: ProjectHostSetupOption,
  b: ProjectHostSetupOption
): number {
  if (a.hostId === LOCAL_EXECUTION_HOST_ID && b.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return -1
  }
  if (b.hostId === LOCAL_EXECUTION_HOST_ID && a.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return 1
  }
  const aDetail = a.kind === 'ready' ? a.path : a.detail
  const bDetail = b.kind === 'ready' ? b.path : b.detail
  return a.label.localeCompare(b.label) || aDetail.localeCompare(bDetail)
}
