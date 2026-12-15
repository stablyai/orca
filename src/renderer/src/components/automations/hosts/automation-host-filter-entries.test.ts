import { expect, it } from 'vitest'
import { projectAutomationList } from '../../../../../shared/automations/ownership/automation-list-scope'
import { makeAutomation } from '../automations-page-fixtures'
import { createAutomationHostCache } from './automation-host-cache'
import { toScopedAutomationHostRows } from './automation-host-cache-rows'
import { buildAutomationHostCatalog } from './automation-host-catalog'
import type { AutomationRuntimeAuthorityInput } from './automation-host-catalog-types'
import {
  automationHostFilterEntries,
  automationHostFilterMenu,
  automationHostKeysWithRows
} from './automation-host-filter-entries'

const removedTargetLabels = new Map([
  ['old', 'Retired'],
  ['unused', 'Unused']
])
function sshWith(targets: { targetId: string; label: string }[]) {
  return {
    targetsHydrated: true,
    targets: targets.map((target) => ({ ...target, generation: 1 })),
    removedTargetLabels,
    connectionStatusByTargetId: new Map()
  }
}
function runtime(
  id: string,
  targets: { targetId: string; label: string }[] = []
): AutomationRuntimeAuthorityInput {
  return {
    environmentId: id,
    label: `Server ${id}`,
    pairingRevision: 1,
    authorityHealth: 'fresh',
    querySupport: 'scoped',
    orphanCount: 0,
    ssh: sshWith(targets)
  }
}
function catalogFor(runtimes: AutomationRuntimeAuthorityInput[]) {
  return buildAutomationHostCatalog({
    desktop: { label: 'Desktop', ssh: sshWith([{ targetId: 'mac', label: 'Server B' }]) },
    runtimeCatalogSettled: true,
    runtimes
  })
}
const pairedCatalog = () =>
  catalogFor([
    runtime('A', [
      { targetId: 'live', label: 'Server B' },
      { targetId: 'named', label: 'Server A' }
    ]),
    runtime('B')
  ])

/** A cache holding one automation for Server A's removed SSH host `old`. */
function cacheWithRemovedHostRows() {
  const cache = createAutomationHostCache({ connectionGeneration: () => 1 })
  const result = projectAutomationList(
    [makeAutomation({ executionTargetType: 'ssh', executionTargetId: 'old' })],
    { storageAuthority: 'runtime', sshTargetGeneration: () => 1, repoConnectionId: () => null }
  )
  const authority = { kind: 'runtime', environmentId: 'A', pairingRevision: 1 } as const
  const request = cache.beginRequest({
    authority,
    selector: { kind: 'ssh', targetId: 'old' }
  })
  cache.commit(request, {
    rows: toScopedAutomationHostRows(authority, { ...result, invalidRows: 0 })
  })
  return cache
}

const removedKeys = (hosts: { stableKey: string; catalogState: string }[]) =>
  hosts.filter((host) => host.catalogState === 'removed').map((host) => host.stableKey)

it('qualifies every non-self route by its authority once several authorities exist', () => {
  const hosts = automationHostFilterEntries(pairedCatalog().entries, new Set(), [], null)
  expect(hosts.map(({ stableKey, label }) => [stableKey, label])).toEqual([
    ['host:desktop:self', 'Desktop'],
    ['host:desktop:ssh:mac', 'Desktop · Server B'],
    ['host:runtime:A:self', 'Server A'],
    ['host:runtime:A:ssh:named', 'Server A · Server A'],
    ['host:runtime:A:ssh:live', 'Server A · Server B'],
    ['host:runtime:B:self', 'Server B']
  ])
})

it('leaves routes unqualified when the desktop is the only authority', () => {
  const hosts = automationHostFilterEntries(catalogFor([]).entries, new Set(), [], null)
  expect(hosts.map((host) => host.label)).toEqual(['Desktop', 'Server B'])
})

it('hides removed hosts unless selected, legacy-scoped or still holding cached rows', () => {
  const catalog = pairedCatalog()
  const hostKeysWithRows = automationHostKeysWithRows(catalog, cacheWithRemovedHostRows().getByKey)
  expect([...hostKeysWithRows]).toEqual(['host:runtime:A:ssh:old'])
  expect(removedKeys(automationHostFilterEntries(catalog.entries, new Set(), [], null))).toEqual([])
  expect(
    removedKeys(
      automationHostFilterEntries(
        catalog.entries,
        hostKeysWithRows,
        ['host:desktop:ssh:old'],
        'host:runtime:B:ssh:unused'
      )
    )
  ).toEqual(['host:desktop:ssh:old', 'host:runtime:A:ssh:old', 'host:runtime:B:ssh:unused'])
})

it('names the menu selection with qualified labels, else the legacy scope', () => {
  const menu = (selectedKeys: string[] | undefined, legacyScopeKey: string | null) =>
    automationHostFilterMenu({
      entries: pairedCatalog().entries,
      hostKeysWithRows: new Set(),
      selectedKeys,
      legacyScopeKey,
      t: (_key, fallback) => fallback
    }).selectedLabel
  expect(menu(['host:runtime:A:ssh:live', 'host:gone'], 'host:runtime:B:self')).toBe(
    'Server A · Server B, host:gone'
  )
  expect(menu(undefined, 'host:runtime:B:self')).toBe('Server B')
  expect(menu([], 'host:runtime:B:ssh:missing')).toBe('Loading host…')
  expect(menu([], null)).toBeNull()
})
