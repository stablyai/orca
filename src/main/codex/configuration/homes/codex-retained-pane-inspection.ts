import {
  getCachedAuthoritativeCodexPaneRegistry,
  warmCodexPaneAccounts
} from './codex-pane-account-registry'

export type RecordedRetainedCodexPaneState = {
  hasRetainedManagedHostPane: boolean
  hasAnyRetainedCodexPane: boolean
  unreadable: boolean
}

/** Single authoritative async snapshot; unreadable or non-authoritative state forces eager reconciliation. */
export async function inspectRecordedRetainedCodexPanes(): Promise<RecordedRetainedCodexPaneState> {
  await warmCodexPaneAccounts()
  const registry = getCachedAuthoritativeCodexPaneRegistry()
  if (!registry) {
    return {
      hasRetainedManagedHostPane: true,
      hasAnyRetainedCodexPane: true,
      unreadable: true
    }
  }
  const panes = Object.values(registry.panes)
  const hasRetainedManagedHostPane = panes.some(
    (record) =>
      record.selectionKey === 'host' &&
      (record.homeRoute === undefined ||
        record.homeRoute === 'shared-home' ||
        (record.homeRoute === 'account-home' && record.accountId !== null))
  )
  const hasLegacyWslPane =
    Boolean(registry.legacyWslAttributionUnknown) ||
    panes.some(
      (record) =>
        record.selectionKey.startsWith('wsl:') &&
        (record.homeRoute === undefined || record.homeRoute === 'wsl-home')
    )
  return {
    hasRetainedManagedHostPane,
    hasAnyRetainedCodexPane: hasRetainedManagedHostPane || hasLegacyWslPane,
    unreadable: false
  }
}
