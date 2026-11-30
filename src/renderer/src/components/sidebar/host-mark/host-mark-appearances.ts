import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  getRepoDialableSshTargetId,
  isOwnedSshTargetId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveHostMarkAppearances,
  type HostMarkAppearance,
  type HostMarkInput,
  type HostMarkOverrides
} from '../../../../../shared/execution-host/appearance/host-mark-appearance'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'

type HostMarkState = Pick<
  AppState,
  'repos' | 'runtimeEnvironments' | 'sshTargetLabels' | 'sshTargetGenerations' | 'settings'
>

/** The registry lists a target a project references even before its label arrives; so must the marks. */
function sshTargetIds(state: HostMarkState): Set<string> {
  const ids = new Set(state.sshTargetLabels.keys())
  for (const repo of state.repos) {
    const targetId = getRepoDialableSshTargetId(repo)
    if (targetId) {
      ids.add(targetId)
    }
  }
  for (const targetId of ids) {
    // VM plumbing is owned by its host, which carries the mark itself.
    if (isOwnedSshTargetId(targetId)) {
      ids.delete(targetId)
    }
  }
  return ids
}

function hostMarkInputs(state: HostMarkState): HostMarkInput[] {
  // A renamed host must keep its derived monogram in step with the label every surface shows.
  const labels = getHostDisplayLabelOverrides(state.settings)
  const hosts: HostMarkInput[] = []
  for (const environment of state.runtimeEnvironments ?? []) {
    const id = toRuntimeExecutionHostId(environment.id)
    hosts.push({
      id,
      label: labels.get(id) ?? environment.name,
      group: 'runtime',
      order: environment.createdAt
    })
  }
  for (const targetId of sshTargetIds(state)) {
    const id = toSshExecutionHostId(targetId)
    hosts.push({
      id,
      label: labels.get(id) ?? (state.sshTargetLabels.get(targetId) || targetId),
      group: 'ssh',
      // An unknown generation must not jump ahead of the known ones.
      order: state.sshTargetGenerations.get(targetId) ?? Number.MAX_SAFE_INTEGER
    })
  }
  return hosts
}

type HostMarkSnapshot = {
  repos: HostMarkState['repos']
  runtimeEnvironments: HostMarkState['runtimeEnvironments']
  sshTargetLabels: HostMarkState['sshTargetLabels']
  sshTargetGenerations: HostMarkState['sshTargetGenerations']
  settings: HostMarkState['settings']
  marks: ReadonlyMap<ExecutionHostId, HostMarkAppearance>
}

let lastSnapshot: HostMarkSnapshot | null = null

/**
 * One resolution per store snapshot: every card, header and picker reads the same slice identities,
 * so the first consumer resolves and the rest reuse its map instead of re-sorting the host list.
 */
export function resolveHostMarkAppearancesForState(
  state: HostMarkState
): ReadonlyMap<ExecutionHostId, HostMarkAppearance> {
  const cached = lastSnapshot
  if (
    cached &&
    cached.repos === state.repos &&
    cached.runtimeEnvironments === state.runtimeEnvironments &&
    cached.sshTargetLabels === state.sshTargetLabels &&
    cached.sshTargetGenerations === state.sshTargetGenerations &&
    cached.settings === state.settings
  ) {
    return cached.marks
  }
  const marks = resolveHostMarkAppearances(
    hostMarkInputs(state),
    state.settings?.hostSettingOverrides
  )
  lastSnapshot = {
    repos: state.repos,
    runtimeEnvironments: state.runtimeEnvironments,
    sshTargetLabels: state.sshTargetLabels,
    sshTargetGenerations: state.sshTargetGenerations,
    settings: state.settings,
    marks
  }
  return marks
}

/** What Auto would pick for this host right now, so the Auto swatch can preview it. */
export function resolveHostAutoMarkColor(
  hosts: readonly HostMarkInput[],
  overrides: HostMarkOverrides,
  hostId: ExecutionHostId
): string | undefined {
  const asAuto = { ...overrides }
  const hostOverrides = asAuto[hostId]
  if (hostOverrides) {
    asAuto[hostId] = { ...hostOverrides, markColor: undefined }
  }
  return resolveHostMarkAppearances(hosts, asAuto).get(hostId)?.color
}

export function useHostMarkAppearances(): ReadonlyMap<ExecutionHostId, HostMarkAppearance> {
  const state = useHostMarkState()
  return useMemo(() => resolveHostMarkAppearancesForState(state), [state])
}

export function useHostAutoMarkColor(hostId: ExecutionHostId): string | undefined {
  const state = useHostMarkState()
  return useMemo(
    () =>
      resolveHostAutoMarkColor(hostMarkInputs(state), state.settings?.hostSettingOverrides, hostId),
    [state, hostId]
  )
}

/** One object per store change, so the hooks above share the same memo key. */
function useHostMarkState(): HostMarkState {
  const repos = useAppStore((s) => s.repos)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const sshTargetGenerations = useAppStore((s) => s.sshTargetGenerations)
  const settings = useAppStore((s) => s.settings)
  return useMemo(
    () => ({ repos, runtimeEnvironments, sshTargetLabels, sshTargetGenerations, settings }),
    [repos, runtimeEnvironments, sshTargetLabels, sshTargetGenerations, settings]
  )
}
