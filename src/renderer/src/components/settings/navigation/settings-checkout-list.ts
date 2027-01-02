import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { Translate } from '@/i18n/use-translate'

export function getSettingsCheckoutFolderName(setup: ProjectHostSetup): string {
  return getRuntimePathBasename(setup.path) || setup.displayName
}

export function getSettingsCheckoutHostId(setup: ProjectHostSetup): ExecutionHostId {
  return setup.executionHostId ?? setup.hostId
}

export function getSettingsProjectNameSuffixes(
  entries: readonly { id: string; title: string; setup: ProjectHostSetup; host: string }[]
): Map<string, string> {
  const hosts = new Map<string, number>()
  const folders = new Map<string, number>()
  const hostKey = (entry: (typeof entries)[number]): string => `${entry.title}\0${entry.host}`
  const folderKey = (entry: (typeof entries)[number]): string =>
    `${hostKey(entry)}\0${getSettingsCheckoutFolderName(entry.setup)}`
  for (const entry of entries) {
    hosts.set(hostKey(entry), (hosts.get(hostKey(entry)) ?? 0) + 1)
    folders.set(folderKey(entry), (folders.get(folderKey(entry)) ?? 0) + 1)
  }
  const suffixCounts = new Map<string, number>()
  const candidates = entries.map((entry) => {
    const suffix =
      hosts.get(hostKey(entry)) === 1
        ? entry.host
        : folders.get(folderKey(entry)) === 1 &&
            getSettingsCheckoutFolderName(entry.setup) !== entry.title
          ? getSettingsCheckoutFolderName(entry.setup)
          : entry.setup.path
    const key = JSON.stringify([entry.title, suffix])
    suffixCounts.set(key, (suffixCounts.get(key) ?? 0) + 1)
    return { entry, key, suffix }
  })
  return new Map(
    candidates.map(({ entry, key, suffix }) => [
      entry.id,
      suffixCounts.get(key) === 1 ? suffix : `${entry.host} · ${entry.setup.path}`
    ])
  )
}

function getSettingsCheckoutHostGroupKey(setup: ProjectHostSetup): string {
  return JSON.stringify([
    setup.hostId,
    getSettingsCheckoutHostId(setup),
    setup.runtimeOwnerEnvironmentId
  ])
}

export function groupSettingsCheckoutsByHost(
  setups: readonly ProjectHostSetup[]
): ProjectHostSetup[][] {
  const groups = new Map<string, ProjectHostSetup[]>()
  for (const setup of setups) {
    const key = getSettingsCheckoutHostGroupKey(setup)
    const group = groups.get(key)
    if (group) {
      group.push(setup)
    } else {
      groups.set(key, [setup])
    }
  }
  return [...groups.values()]
}

export type SettingsCheckoutMachineKind = 'local' | 'remote'
type SettingsCheckoutMachineCounts = {
  kind: SettingsCheckoutMachineKind
  count: number
  machines: { label: string; count: number }[]
}

export function getSettingsCheckoutMachineKind(
  setup: ProjectHostSetup
): SettingsCheckoutMachineKind {
  return parseExecutionHostId(getSettingsCheckoutHostId(setup))?.kind === 'local'
    ? 'local'
    : 'remote'
}

/** One entry per machine kind present (this computer, then remote), each listing its machines by label. */
export function countSettingsCheckoutMachines(
  hostGroups: readonly (readonly ProjectHostSetup[])[],
  labels: readonly string[]
): SettingsCheckoutMachineCounts[] {
  return (['local', 'remote'] as const).flatMap((kind) => {
    const machines = hostGroups
      .map((group, index) => ({ group, label: labels[index] ?? '' }))
      .filter(({ group }) => getSettingsCheckoutMachineKind(group[0]) === kind)
      .map(({ group, label }) => ({ label, count: group.length }))
      .sort((a, b) => compareDisplayName(a.label, b.label))
    const count = machines.reduce((total, machine) => total + machine.count, 0)
    return count > 0 ? [{ kind, count, machines }] : []
  })
}

/** Machines by label with their checkout counts, capped, led by the kind's total when it spans several machines. */
export function formatSettingsCheckoutMachineList(
  { count, machines }: Pick<SettingsCheckoutMachineCounts, 'count' | 'machines'>,
  t: Translate,
  limit = 5
): string {
  const withCount = (name: string, value: number): string =>
    t('settings.projects.machineCheckoutCount', '{{name}} ({{count}})', { name, count: value })
  const shown = machines
    .slice(0, limit)
    .map(({ label, count: machineCount }) =>
      machineCount > 1 ? withCount(label, machineCount) : label
    )
  const hidden = machines.length - shown.length
  const list = [
    ...shown,
    ...(hidden > 0
      ? [t('settings.projects.moreMachines', '+{{count}} more', { count: hidden })]
      : [])
  ].join(', ')
  return machines.length > 1
    ? t('settings.projects.checkoutsOnMachines', '{{count}} checkouts: {{machines}}', {
        count,
        machines: list
      })
    : list
}
