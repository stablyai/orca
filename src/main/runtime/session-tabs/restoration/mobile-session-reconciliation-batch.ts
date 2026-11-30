import type { BrowserPageInventoryEntry } from '../../../../shared/browser/runtime/browser-page-inventory'
import { isStructuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  appendChatTabOrder,
  getMobileSessionSnapshotTabIdentityKeys,
  mergeMobileSessionSnapshotTabs,
  mergeMobileSessionTabGroups
} from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import {
  normalizeMobileSessionTabSelection,
  preserveLegacyPendingNavigation,
  resolveMobileSessionActiveTab
} from '../layout/mobile-session-tab-selection'
import { mobileSnapshotInventoryOnlyChanged } from '../publication/mobile-session-snapshot-equality'
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'
import { collectSnapshotPtyIds } from '../publication/mobile-session-snapshots-by-worktree'

export type AcceptedMobileSnapshotBase = {
  publicationEpoch: string
  rendererVersion: number
  worktreeInstanceId?: string
  browserPageInventory?: BrowserPageInventoryEntry[]
}

export type MobileSessionReconciliationBatchInput = {
  frames: readonly RuntimeMobileSessionTabsPublication[]
  /** Only populated for frames whose existing snapshot holds only agent-session tabs (or is empty). */
  existingByWorktree: Record<string, RuntimeMobileSessionTabsSnapshot>
  acceptedByWorktree: Record<string, AcceptedMobileSnapshotBase>
  includeTitlePublisher: boolean
  /** Omitted when identical to `frames` so the array is not cloned twice across IPC. */
  publishedSnapshots?: readonly RuntimeMobileSessionTabsPublication[]
}

export type MobileSessionReconciledFrame =
  | { status: 'skip' }
  | { status: 'resync' }
  | {
      status: 'reconciled'
      unchangedFromFrame: boolean
      snapshot?: RuntimeMobileSessionTabsSnapshot
      rendererTabCount: number
      rendererTabIdentityKeys: string[]
      titlePublisherSurfaceIds?: string[]
      ptyIds: string[]
      changed: boolean
    }

export type MobileSessionReconciliationBatchResult = {
  items: MobileSessionReconciledFrame[]
}

export function indexPublishedSnapshotsByWorktree(
  publishedSnapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined
): Map<string, RuntimeMobileSessionTabsPublication> | undefined {
  if (!publishedSnapshots?.length) {
    return undefined
  }
  const byWorktree = new Map<string, RuntimeMobileSessionTabsPublication>()
  for (const published of publishedSnapshots) {
    if (!byWorktree.has(published.worktree)) {
      byWorktree.set(published.worktree, published)
    }
  }
  return byWorktree
}

export function extractTitlePublisherSurfaceIds(
  published: RuntimeMobileSessionTabsPublication | undefined
): string[] {
  if (!published) {
    return []
  }
  const surfaceIds: string[] = []
  for (const tab of published.tabs) {
    if (tab.type === 'terminal' && tab.resolvesSessionTitle) {
      surfaceIds.push(tab.id)
    }
  }
  return surfaceIds
}

export function collectRendererTabIdentityKeys(
  tabs: readonly RuntimeMobileSessionTabsSnapshot['tabs'][number][]
): string[] {
  const keys: string[] = []
  for (const tab of tabs) {
    for (const key of getMobileSessionSnapshotTabIdentityKeys(tab)) {
      keys.push(key)
    }
  }
  return keys
}

function mergePureAgentSessionPreservedTabs(
  incoming: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  incomingIdentityKeys: readonly string[]
): RuntimeMobileSessionTabsSnapshot {
  const snapshot = preserveLegacyPendingNavigation(incoming, existing)
  if (!existing || existing.tabs.length === 0) {
    return normalizeMobileSessionTabSelection(snapshot)
  }
  const incomingIds = new Set(incomingIdentityKeys)
  const preservedTabs = existing.tabs.filter(
    (tab) => !getMobileSessionSnapshotTabIdentityKeys(tab).some((id) => incomingIds.has(id))
  )
  if (preservedTabs.length === 0) {
    return normalizeMobileSessionTabSelection(snapshot)
  }
  const tabs = mergeMobileSessionSnapshotTabs(snapshot.tabs, preservedTabs)
  const activeTab =
    snapshot.tabGroups !== undefined
      ? resolveMobileSessionActiveTab(snapshot, tabs)
      : (tabs.find((tab) => tab.id === snapshot.activeTabId) ??
        tabs.find((tab) => tab.isActive) ??
        tabs.find((tab) => tab.id === existing.activeTabId) ??
        tabs[0] ??
        null)
  const tabGroups = appendChatTabOrder(
    mergeMobileSessionTabGroups(
      snapshot.worktree,
      snapshot.tabGroups ?? existing.tabGroups ?? [],
      tabs,
      activeTab?.type === 'terminal' ? activeTab : null,
      existing.tabGroups
    ),
    existing.tabGroups,
    preservedTabs
  )
  let activeGroupId =
    snapshot.tabGroups !== undefined
      ? snapshot.activeGroupId
      : (snapshot.activeGroupId ?? existing.activeGroupId ?? null)
  if (snapshot.tabGroups === undefined && snapshot.activeTabId) {
    const selectedId =
      activeTab?.id === snapshot.activeTabId && activeTab.type === 'terminal'
        ? activeTab.parentTabId
        : snapshot.activeTabId
    const group =
      tabGroups.find((candidate) => candidate.tabOrder.includes(selectedId)) ??
      tabGroups.find((candidate) => candidate.id === activeGroupId)
    if (group) {
      group.activeTabId = selectedId
      if (isStructuredAgentSessionHostTabId(selectedId) && !group.tabOrder.includes(selectedId)) {
        group.tabOrder = [...group.tabOrder, selectedId]
      }
      activeGroupId = group.id
    }
  }
  return normalizeMobileSessionTabSelection({
    ...snapshot,
    publicationEpoch: snapshot.publicationEpoch.split(':headless-merge:')[0]!,
    snapshotVersion: Math.max(snapshot.snapshotVersion, existing.snapshotVersion),
    activeGroupId,
    activeTabId: snapshot.activeTabId ?? activeTab?.id ?? null,
    activeTabType: snapshot.activeTabId ? snapshot.activeTabType : (activeTab?.type ?? null),
    tabGroups,
    tabs
  })
}

export function reconcileMobileSessionBatch(
  input: MobileSessionReconciliationBatchInput
): MobileSessionReconciliationBatchResult {
  const publishedSource = input.publishedSnapshots ?? input.frames
  const publishedByWorktree = input.includeTitlePublisher
    ? indexPublishedSnapshotsByWorktree(publishedSource)
    : undefined
  const items: MobileSessionReconciledFrame[] = new Array(input.frames.length)
  for (let index = 0; index < input.frames.length; index++) {
    const frame = input.frames[index]!
    const existing = input.existingByWorktree[frame.worktree]
    const accepted = input.acceptedByWorktree[frame.worktree]
    if (
      accepted &&
      accepted.publicationEpoch === frame.publicationEpoch &&
      frame.snapshotVersion <= accepted.rendererVersion
    ) {
      // Pure agent-session existing snapshots never have stale preserved tabs.
      items[index] = { status: 'skip' }
      continue
    }
    const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
    if (!snapshot) {
      items[index] = { status: 'resync' }
      continue
    }
    const rendererTabIdentityKeys = collectRendererTabIdentityKeys(snapshot.tabs)
    const merged = mergePureAgentSessionPreservedTabs(snapshot, existing, rendererTabIdentityKeys)
    const storedVersion = existing
      ? Math.max(merged.snapshotVersion, existing.snapshotVersion + 1)
      : merged.snapshotVersion
    const versioned =
      storedVersion === merged.snapshotVersion
        ? merged
        : { ...merged, snapshotVersion: storedVersion }
    const proofed = preserveTerminalRetirementProofs(versioned, existing)
    const stamped = stampMobileSnapshotVersion(proofed, existing)
    const titlePublisherSurfaceIds = input.includeTitlePublisher
      ? extractTitlePublisherSurfaceIds(publishedByWorktree?.get(snapshot.worktree))
      : undefined
    const ptyIds = [...collectSnapshotPtyIds(stamped)]
    const changed = !existing || !mobileSnapshotInventoryOnlyChanged(existing, stamped)
    const unchangedFromFrame = stamped === frame
    items[index] = {
      status: 'reconciled',
      unchangedFromFrame,
      ...(unchangedFromFrame ? {} : { snapshot: stamped }),
      rendererTabCount: snapshot.tabs.length,
      rendererTabIdentityKeys,
      ...(titlePublisherSurfaceIds !== undefined ? { titlePublisherSurfaceIds } : {}),
      ptyIds,
      changed
    }
  }
  return { items }
}
