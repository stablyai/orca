import {
  getCachedAuthoritativeCodexPaneRegistry,
  warmCodexPaneAccounts
} from './codex-pane-account-registry'
import { isRetainedManagedHostCodexPaneRecord } from './codex-pane-account-registry-parse'

export type RecordedRetainedCodexPaneState = {
  hasRetainedManagedHostPane: boolean
  hasAnyRetainedCodexPane: boolean
  hasRemovedAccountPane: boolean
  unreadable: boolean
}

/** Single authoritative async snapshot; unreadable or non-authoritative state forces eager reconciliation. */
export async function inspectRecordedRetainedCodexPanes(
  existingAccountIds?: ReadonlySet<string>
): Promise<RecordedRetainedCodexPaneState> {
  await warmCodexPaneAccounts()
  const registry = getCachedAuthoritativeCodexPaneRegistry()
  if (!registry) {
    return {
      hasRetainedManagedHostPane: true,
      hasAnyRetainedCodexPane: true,
      hasRemovedAccountPane: false,
      unreadable: true
    }
  }
  const panes = Object.values(registry.panes)
  const hasRetainedManagedHostPane = panes.some((record) =>
    isRetainedManagedHostCodexPaneRecord(record, existingAccountIds)
  )
  const hasLegacyWslPane =
    Boolean(registry.legacyWslAttributionUnknown) ||
    panes.some(
      (record) =>
        record.selectionKey.startsWith('wsl:') &&
        (record.homeRoute === undefined || record.homeRoute === 'wsl-home')
    )
  const hasRemovedAccountPane =
    existingAccountIds !== undefined &&
    panes.some((record) => record.accountId !== null && !existingAccountIds.has(record.accountId))
  return {
    hasRetainedManagedHostPane,
    hasAnyRetainedCodexPane: hasRetainedManagedHostPane || hasLegacyWslPane,
    hasRemovedAccountPane,
    unreadable: false
  }
}
