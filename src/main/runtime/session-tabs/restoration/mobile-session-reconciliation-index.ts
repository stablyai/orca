import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'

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
  tabs: readonly RuntimeMobileSessionTabsSnapshot['tabs'][number][]
): Set<string> {
  const keys = new Set<string>()
  for (const tab of tabs) {
    for (const key of getMobileSessionSnapshotTabIdentityKeys(tab)) {
      keys.add(key)
    }
  }
  return keys
}

export function collectTitlePublisherSurfaceIds(
  published: RuntimeMobileSessionTabsPublication | undefined
): Set<string> {
  const surfaceIds = new Set<string>()
  if (!published) {
    return surfaceIds
  }
  for (const tab of published.tabs) {
    if (tab.type === 'terminal' && tab.resolvesSessionTitle) {
      surfaceIds.add(tab.id)
    }
  }
  return surfaceIds
}
