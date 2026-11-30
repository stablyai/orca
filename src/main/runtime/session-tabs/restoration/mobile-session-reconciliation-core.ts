import type { BrowserPageInventoryEntry } from '../../../../shared/browser/runtime/browser-page-inventory'
import { isStructuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  appendBrowserTabOrder,
  collectBrowserGroupAssignment
} from '../../session-lifecycle/projection/mobile-session-browser-group-projection'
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
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'

export type MobileSessionReconciliationAcceptedState = {
  publicationEpoch: string
  rendererVersion: number
  worktreeInstanceId?: string
  browserPageInventory?: BrowserPageInventoryEntry[]
  hasStalePreservedTab?: boolean
}

export type MobileSessionReconciliationBatchInput = {
  frames: readonly RuntimeMobileSessionTabsPublication[]
  publishedSnapshots?: readonly RuntimeMobileSessionTabsPublication[]
  includeTitlePublisher: boolean
  existingByWorktree?: Record<string, RuntimeMobileSessionTabsSnapshot>
  acceptedByWorktree?: Record<string, MobileSessionReconciliationAcceptedState>
  preservedTabsByWorktree?: Record<string, readonly RuntimeMobileSessionSnapshotTab[]>
  deferStoreFinalization?: boolean
}

export type MobileSessionReconciliationFrameOutcome =
  | { kind: 'skipped'; worktree: string }
  | { kind: 'resync'; worktree: string }
  | {
      kind: 'commit'
      worktree: string
      reuseFrameIndex?: number
      snapshot?: RuntimeMobileSessionTabsSnapshot
      rendererVersion: number
      rendererTabCount: number
      rendererTabIdentityKeys: string[]
      publicationEpoch: string
      worktreeInstanceId?: string
      browserPageInventory?: BrowserPageInventoryEntry[]
      titlePublisherSurfaceIds?: string[]
    }

export type MobileSessionReconciliationBatchResult = {
  outcomes: MobileSessionReconciliationFrameOutcome[]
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

export function collectRendererTabIdentityKeys(
  tabs: readonly RuntimeMobileSessionSnapshotTab[]
): string[] {
  const keys = new Set<string>()
  for (const tab of tabs) {
    for (const key of getMobileSessionSnapshotTabIdentityKeys(tab)) {
      keys.add(key)
    }
  }
  return [...keys]
}

export function collectTitlePublisherSurfaceIds(
  published: RuntimeMobileSessionTabsPublication | undefined
): string[] {
  const surfaceIds = new Set<string>()
  if (!published) {
    return []
  }
  for (const tab of published.tabs) {
    if (tab.type === 'terminal' && tab.resolvesSessionTitle) {
      surfaceIds.add(tab.id)
    }
  }
  return [...surfaceIds]
}

export function mergePreservedHeadlessMobileSessionSnapshot(
  incoming: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  preservedTabs: readonly RuntimeMobileSessionSnapshotTab[]
): RuntimeMobileSessionTabsSnapshot {
  const snapshot = preserveLegacyPendingNavigation(incoming, existing)
  if (!existing || preservedTabs.length === 0) {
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
  const browserTabIds = preservedTabs.filter((tab) => tab.type === 'browser').map((tab) => tab.id)
  const tabGroups = appendChatTabOrder(
    appendBrowserTabOrder(
      mergeMobileSessionTabGroups(
        snapshot.worktree,
        snapshot.tabGroups ?? existing.tabGroups ?? [],
        tabs,
        activeTab?.type === 'terminal' ? activeTab : null,
        existing.tabGroups
      ),
      browserTabIds,
      undefined,
      collectBrowserGroupAssignment(existing.tabGroups, browserTabIds)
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
  const normalizedPublicationEpoch = snapshot.publicationEpoch.split(':headless-merge:')[0]!
  return normalizeMobileSessionTabSelection({
    ...snapshot,
    publicationEpoch: normalizedPublicationEpoch,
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
  const publishedByWorktree = input.includeTitlePublisher
    ? indexPublishedSnapshotsByWorktree(input.publishedSnapshots ?? input.frames)
    : undefined
  const outcomes: MobileSessionReconciliationFrameOutcome[] = []

  for (let index = 0; index < input.frames.length; index++) {
    const frame = input.frames[index]!
    const existing = input.existingByWorktree?.[frame.worktree]
    const accepted = input.acceptedByWorktree?.[frame.worktree]
    if (
      accepted &&
      accepted.publicationEpoch === frame.publicationEpoch &&
      frame.snapshotVersion <= accepted.rendererVersion &&
      !(
        existing &&
        frame.snapshotVersion === accepted.rendererVersion &&
        accepted.hasStalePreservedTab
      )
    ) {
      outcomes.push({ kind: 'skipped', worktree: frame.worktree })
      continue
    }
    const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
    if (!snapshot) {
      outcomes.push({ kind: 'resync', worktree: frame.worktree })
      continue
    }
    const preservedTabs = input.preservedTabsByWorktree?.[frame.worktree] ?? []
    const merged = mergePreservedHeadlessMobileSessionSnapshot(snapshot, existing, preservedTabs)
    const storedVersion = existing
      ? Math.max(merged.snapshotVersion, existing.snapshotVersion + 1)
      : merged.snapshotVersion
    let finalSnapshot =
      storedVersion === merged.snapshotVersion
        ? merged
        : { ...merged, snapshotVersion: storedVersion }
    if (!input.deferStoreFinalization) {
      finalSnapshot = preserveTerminalRetirementProofs(finalSnapshot, existing)
      finalSnapshot = stampMobileSnapshotVersion(finalSnapshot, existing)
    }
    const rendererTabIdentityKeys = collectRendererTabIdentityKeys(snapshot.tabs)
    const titlePublisherSurfaceIds = input.includeTitlePublisher
      ? collectTitlePublisherSurfaceIds(publishedByWorktree?.get(snapshot.worktree))
      : undefined
    const reuseFrame = finalSnapshot === snapshot && !('browserPageInventoryBaseVersion' in frame)
    outcomes.push({
      kind: 'commit',
      worktree: snapshot.worktree,
      ...(reuseFrame ? { reuseFrameIndex: index } : { snapshot: finalSnapshot }),
      rendererVersion: snapshot.snapshotVersion,
      rendererTabCount: snapshot.tabs.length,
      rendererTabIdentityKeys,
      publicationEpoch: snapshot.publicationEpoch,
      ...(snapshot.worktreeInstanceId !== undefined
        ? { worktreeInstanceId: snapshot.worktreeInstanceId }
        : {}),
      ...(snapshot.browserPageInventory !== undefined
        ? { browserPageInventory: snapshot.browserPageInventory }
        : {}),
      ...(titlePublisherSurfaceIds !== undefined ? { titlePublisherSurfaceIds } : {})
    })
  }

  return { outcomes }
}
