import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Translate } from '@/i18n/use-translate'

export function getSettingsCheckoutsSearchEntry(
  setups: readonly ProjectHostSetup[],
  t: Translate,
  hostLabels: readonly string[] = []
) {
  return {
    title: t('settings.projects.checkouts', 'Checkouts'),
    keywords: [
      ...hostLabels,
      ...setups.flatMap((setup) => {
        const host = parseExecutionHostId(getSettingsCheckoutHostId(setup))
        return host?.kind === 'ssh'
          ? [setup.path, 'ssh', host.targetId]
          : host?.kind === 'runtime'
            ? [setup.path, 'remote', 'server']
            : [setup.path]
      })
    ]
  }
}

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

export function getSettingsCheckoutHostGroupKey(setup: ProjectHostSetup): string {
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
