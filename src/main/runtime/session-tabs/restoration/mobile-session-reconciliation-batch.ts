import type { BrowserPageInventoryEntry } from '../../../../shared/browser/runtime/browser-page-inventory'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import {
  normalizeMobileSessionTabSelection,
  preserveLegacyPendingNavigation
} from '../layout/mobile-session-tab-selection'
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
    const accepted = input.acceptedByWorktree[frame.worktree]
    if (
      accepted &&
      accepted.publicationEpoch === frame.publicationEpoch &&
      frame.snapshotVersion <= accepted.rendererVersion
    ) {
      items[index] = { status: 'skip' }
      continue
    }
    const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
    if (!snapshot) {
      items[index] = { status: 'resync' }
      continue
    }
    const normalized = normalizeMobileSessionTabSelection(
      preserveLegacyPendingNavigation(snapshot, undefined)
    )
    const stamped = stampMobileSnapshotVersion(normalized, undefined)
    const rendererTabIdentityKeys = collectRendererTabIdentityKeys(snapshot.tabs)
    const titlePublisherSurfaceIds = input.includeTitlePublisher
      ? extractTitlePublisherSurfaceIds(publishedByWorktree?.get(snapshot.worktree))
      : undefined
    const ptyIds = [...collectSnapshotPtyIds(stamped)]
    const unchangedFromFrame = stamped === frame
    items[index] = {
      status: 'reconciled',
      unchangedFromFrame,
      ...(unchangedFromFrame ? {} : { snapshot: stamped }),
      rendererTabCount: snapshot.tabs.length,
      rendererTabIdentityKeys,
      ...(titlePublisherSurfaceIds !== undefined ? { titlePublisherSurfaceIds } : {}),
      ptyIds
    }
  }
  return { items }
}
