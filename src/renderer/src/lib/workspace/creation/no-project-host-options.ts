import type { Translate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import { getExecutionHostHealthLabel } from '@/runtime/hosts/display/runtime-host-copy'
import {
  getExecutionHostLabel,
  isOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '#shared/execution-host/execution-host-registry-entry'
import {
  indexExecutionHostsById,
  isMergedAwayExecutionHost
} from '#shared/execution-host/managed-orcad-execution-host'
import {
  executionHostRouteId,
  isRelayedWslExecutionHostId
} from '#shared/remote-runtime/relay/relayed-wsl-direct-copies'
import {
  isRelayedWslMachineUnverified,
  relayedWslHostOf
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  compareProjectHostSetupOptions,
  getHostConnectAction,
  isEphemeralVmProjectHost,
  type ProjectHostSetupOption
} from './project-host-setup-options'

type NoProjectHostRules = {
  /** The form would start a thread as it is, which SSH hosts cannot make a folder for. */
  startsThread: boolean
  /** A browser has no computer of its own to run on. */
  isWebClient: boolean
  /** Offer Connect on SSH hosts, which gives them the Orca server a thread's folder needs. */
  connectsSsh?: boolean
}

export function canHostWithoutProject(hostId: ExecutionHostId, rules: NoProjectHostRules): boolean {
  const kind = parseRoutableExecutionHostId(hostId)?.kind
  return (
    kind !== undefined &&
    !(rules.startsThread && kind === 'ssh') &&
    !(rules.isWebClient && kind === 'local')
  )
}

/** The host a form without a project runs on: the user's pick, else the default, else this computer. */
export function resolveNoProjectHostId(
  hosts: readonly ExecutionHostRegistryEntry[],
  pickedHostId: ExecutionHostId | null,
  defaultHostId: ExecutionHostId | null,
  rules: NoProjectHostRules
): ExecutionHostId | null {
  const hostsById = indexExecutionHostsById(hosts)
  // A missing or incompatible pick must stay blocked until the user switches machines.
  if (pickedHostId) {
    // A managed server can temporarily fold into SSH, which has no pairing to save.
    return parseRoutableExecutionHostId(pickedHostId)?.kind === 'runtime'
      ? pickedHostId
      : executionHostRouteId(hostsById, pickedHostId)
  }
  if (defaultHostId) {
    const route = executionHostRouteId(hostsById, defaultHostId)
    if (canHostWithoutProject(route, rules) && !isEphemeralVmProjectHost(hostsById.get(route))) {
      return route
    }
  }
  return rules.isWebClient
    ? (hosts.find((host) => host.kind === 'runtime' && isListed(host, rules.isWebClient))?.id ??
        null)
    : LOCAL_EXECUTION_HOST_ID
}

function isListed(
  host: ExecutionHostRegistryEntry,
  isWebClient: boolean,
  selectedHostId?: ExecutionHostId | null
): boolean {
  const parsed = parseExecutionHostId(host.id)
  // Keep a selected WSL relay in place of its direct copy.
  const relay =
    selectedHostId && isRelayedWslExecutionHostId(selectedHostId) ? selectedHostId : null
  return !(
    (isMergedAwayExecutionHost(host) && host.id !== relay) ||
    (relay && host.aliasHostIds?.includes(relay)) ||
    isEphemeralVmProjectHost(host) ||
    (parsed?.kind === 'ssh' && isOwnedSshTargetId(parsed.targetId)) ||
    (isWebClient && parsed?.kind === 'local')
  )
}

/** Run on rows for a form without a project: every host, so `projectId` and `repoId` name nothing. */
export function buildNoProjectHostOptions(
  hosts: readonly ExecutionHostRegistryEntry[],
  selectedHostId: ExecutionHostId | null,
  rules: NoProjectHostRules,
  t: Translate
): ProjectHostSetupOption[] {
  const options = hosts
    .filter((host) => isListed(host, rules.isWebClient, selectedHostId))
    .map((host): ProjectHostSetupOption => {
      const row = {
        id: host.id,
        projectId: '',
        hostId: host.id,
        label: translateHostDisplayLabel(host, t)
      }
      // A connected SSH host still listed as one runs the old relay, not an Orca server.
      const awaitsServer = rules.connectsSsh && host.kind === 'ssh' && host.health !== 'available'
      const needsProject = !awaitsServer && !canHostWithoutProject(host.id, rules)
      const relay = relayedWslHostOf(host.id)
      const checking = relay && isRelayedWslMachineUnverified(relay.pairedEnvironmentId)
      if (!needsProject && !checking && (host.health === 'available' || host.health === 'local')) {
        return { ...row, kind: 'ready', repoId: '', detail: host.id, path: '' }
      }
      const detail = needsProject
        ? t('startPage.hostNeedsProject', 'Needs a project')
        : checking && host.health === 'available'
          ? getExecutionHostHealthLabel('connecting', undefined, t)
          : relay?.stopped
            ? t('hosts.relayedWsl.stopped', 'Stopped. Start it in Orca on {{machine}}', {
                machine: relay.pairedName
              })
            : getExecutionHostHealthLabel(host.health, host.blockedReason, t, host.vmState)
      // Connect can wake an idle distro. Only its own machine can start a stopped one.
      const connectAction =
        needsProject || relay?.stopped
          ? undefined
          : host.health === 'suspended' && relay?.idle
            ? { kind: 'runtime' as const, environmentId: relay.environmentId }
            : getHostConnectAction(host)
      return {
        ...row,
        kind: 'needs-setup',
        detail,
        isAvailable: false,
        attention: host.health === 'error',
        canSetLocation: false,
        ...(connectAction ? { connectAction } : {})
      }
    })
  if (selectedHostId && !options.some((option) => option.hostId === selectedHostId)) {
    options.push({
      id: selectedHostId,
      projectId: '',
      hostId: selectedHostId,
      label: getExecutionHostLabel(selectedHostId),
      kind: 'needs-setup',
      detail: t('startPage.hostUnavailable', 'This host is unavailable. Choose another host.'),
      isAvailable: false,
      attention: false,
      canSetLocation: false
    })
  }
  return options.sort(compareProjectHostSetupOptions)
}
