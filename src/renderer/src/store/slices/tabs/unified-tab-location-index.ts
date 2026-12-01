import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { readRecordChanges } from '../../record-transitions/keyed-record-change-reads'
import {
  liveTabTitleStoreFor,
  readLiveTabLabel
} from '../../keyed-subscriptions/live-tab-title-store'

export type UnifiedTabLocation = { tab: Tab; worktreeId: string }

const unifiedTabLocationIndex = new WeakMap<
  Record<string, Tab[]>,
  Map<string, UnifiedTabLocation>
>()
let lastUnifiedTabMapRef: WeakRef<Record<string, Tab[]>> | null = null

/** Incremental O(1) lookup of unified tab by id across workspaces using transition links. */
export function getUnifiedTabLocation(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string
): UnifiedTabLocation | undefined {
  let index = unifiedTabLocationIndex.get(unifiedTabsByWorktree)
  if (!index) {
    const prevMap = lastUnifiedTabMapRef?.deref()
    const prevIndex = prevMap ? unifiedTabLocationIndex.get(prevMap) : undefined
    const changes = prevMap && prevIndex ? readRecordChanges(unifiedTabsByWorktree, prevMap) : null
    if (changes?.kind === 'addressed' && prevIndex && prevMap) {
      index = new Map(prevIndex)
      for (const worktreeId of changes.keys) {
        for (const tab of prevMap[worktreeId] ?? []) {
          if (index.get(tab.id)?.worktreeId === worktreeId) {
            index.delete(tab.id)
          }
        }
        for (const tab of unifiedTabsByWorktree[worktreeId] ?? []) {
          index.set(tab.id, { tab, worktreeId })
        }
      }
    } else {
      index = new Map()
      for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree)) {
        for (const tab of tabs) {
          index.set(tab.id, { tab, worktreeId })
        }
      }
    }
    unifiedTabLocationIndex.set(unifiedTabsByWorktree, index)
    lastUnifiedTabMapRef = new WeakRef(unifiedTabsByWorktree)
  }
  return index.get(tabId)
}

/** Updates a unified tab's live display label in the keyed title store without cloning unifiedTabsByWorktree. */
export function applyKeyedTabLabel(
  store: { getState?: unknown },
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string,
  label: string
): void {
  const found = getUnifiedTabLocation(unifiedTabsByWorktree, tabId)
  if (!found || readLiveTabLabel(tabId, found.tab.label, store) === label) {
    return
  }
  liveTabTitleStoreFor(store).applyUpdates({
    tabLabels: [[tabId, label === found.tab.label ? undefined : label]]
  })
}
