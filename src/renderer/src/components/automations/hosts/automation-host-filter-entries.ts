import type { AutomationHostCacheEntry } from './automation-host-cache-types'
import type {
  AutomationHostCatalog,
  AutomationHostCatalogEntry
} from './automation-host-catalog-types'
import { automationAuthorityCatalogKey } from './automation-host-catalog-types'
import type { StableAutomationCatalogRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isExecutionHostHidden } from '../../../../../shared/execution-host/hidden-remote-hosts'
import type { Translate } from '@/i18n/use-translate'

export function isAutomationCatalogRefHidden(
  ref: StableAutomationCatalogRef,
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): boolean {
  if (hiddenHostIds.size === 0) {
    return false
  }
  if (
    ref.authority.kind === 'runtime' &&
    isExecutionHostHidden(toRuntimeExecutionHostId(ref.authority.environmentId), hiddenHostIds)
  ) {
    return true
  }
  return (
    ref.authority.kind === 'desktop' &&
    ref.selector.kind === 'ssh' &&
    isExecutionHostHidden(toSshExecutionHostId(ref.selector.targetId), hiddenHostIds)
  )
}

export function filterAutomationHostCatalogForHiddenHosts(
  catalog: AutomationHostCatalog,
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): AutomationHostCatalog {
  if (hiddenHostIds.size === 0) {
    return catalog
  }
  const entries = catalog.entries.filter(
    (entry) => !isAutomationCatalogRefHidden(entry.stableRef, hiddenHostIds)
  )
  return entries.length === catalog.entries.length
    ? catalog
    : {
        ...catalog,
        entries,
        byStableKey: new Map(entries.map((entry) => [entry.stableKey, entry]))
      }
}

/** Covers every cached host, not just those in view: a legacy scope limits rows, not the menu. */
export function automationHostKeysWithRows(
  catalog: AutomationHostCatalog,
  entry: (stableKey: string) => AutomationHostCacheEntry | null
): ReadonlySet<string> {
  return new Set(
    catalog.entries
      .filter((host) => (entry(host.stableKey)?.data.length ?? 0) > 0)
      .map((host) => host.stableKey)
  )
}

/** Removed hosts stay only while selected or still holding rows; with several authorities, every route is qualified by its authority so same-name hosts stay distinct in the flat menu. */
export function automationHostFilterEntries(
  entries: readonly AutomationHostCatalogEntry[],
  hostKeysWithRows: ReadonlySet<string>,
  selectedKeys: readonly string[],
  legacyScopeKey: string | null
): AutomationHostCatalogEntry[] {
  const selected = new Set(selectedKeys)
  const qualify =
    new Set(entries.map((entry) => automationAuthorityCatalogKey(entry.stableRef.authority))).size >
    1
  return entries
    .filter(
      (entry) =>
        entry.catalogState !== 'removed' ||
        entry.stableKey === legacyScopeKey ||
        selected.has(entry.stableKey) ||
        hostKeysWithRows.has(entry.stableKey)
    )
    .map((entry) =>
      qualify && entry.kind !== 'self'
        ? { ...entry, label: `${entry.authorityLabel} · ${entry.label}` }
        : entry
    )
}

export type AutomationHostFilterMenu = {
  hosts: AutomationHostCatalogEntry[]
  /** Names the menu selection, else the legacy scope; null when neither narrows the list. */
  selectedLabel: string | null
}

export function automationHostFilterMenu(input: {
  entries: readonly AutomationHostCatalogEntry[]
  hostKeysWithRows: ReadonlySet<string>
  selectedKeys: readonly string[] | undefined
  legacyScopeKey: string | null
  t: Translate
}): AutomationHostFilterMenu {
  const selectedKeys = input.selectedKeys ?? []
  const hosts = automationHostFilterEntries(
    input.entries,
    input.hostKeysWithRows,
    selectedKeys,
    input.legacyScopeKey
  )
  const label = (stableKey: string) => hosts.find((host) => host.stableKey === stableKey)?.label
  if (selectedKeys.length > 0) {
    return { hosts, selectedLabel: selectedKeys.map((key) => label(key) ?? key).join(', ') }
  }
  if (input.legacyScopeKey === null) {
    return { hosts, selectedLabel: null }
  }
  const loading = input.t('auto.components.automations.hostPicker.loadingHost', 'Loading host…')
  return { hosts, selectedLabel: label(input.legacyScopeKey) ?? loading }
}
