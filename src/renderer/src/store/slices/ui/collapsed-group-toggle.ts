import type { UISlice } from './ui-slice-contract'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { isGroupByCollapseKey } from '../../../../../shared/sidebar-list/hosts/host-section-collapse'
import type { AppStoreGet, AppStoreSet } from '../../types'

type FoldChange = { token: symbol; from?: symbol; keys?: readonly string[] }
const changes = new WeakMap<ReadonlySet<string>, FoldChange>()

/** Provenance without retaining earlier fold sets; unknown replacements still recount. */
export function recordCollapsedGroupChanges(
  previous: ReadonlySet<string>,
  next: Set<string>,
  keys: Iterable<string>
): Set<string> {
  if (next === previous) {
    return next
  }
  const changed = new Set<string>()
  for (const key of keys) {
    if (previous.has(key) !== next.has(key)) {
      changed.add(key)
    }
  }
  const from = changes.get(previous) ?? { token: Symbol() }
  changes.set(previous, from)
  changes.set(next, { token: Symbol(), from: from.token, keys: [...changed] })
  return next
}

export function toggleCollapsedGroupSet(previous: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(previous)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return recordCollapsedGroupChanges(previous, next, [key])
}

export function changedCollapsedGroupKeys(
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>
): readonly string[] | undefined {
  const change = changes.get(next)
  return change?.from === changes.get(previous)?.token ? change?.keys : undefined
}

export function createGroupPreferenceActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    groupBy: 'repo',
    setGroupBy: (groupBy) => {
      const { groupBy: current, collapsedGroups } = get()
      if (groupBy === current) {
        return
      }
      const kept = [...collapsedGroups].filter((key) => !isGroupByCollapseKey(key))
      const changed = kept.length !== collapsedGroups.size
      window.api.ui
        .set(changed ? { groupBy, collapsedGroups: kept } : { groupBy })
        .catch(console.error)
      set({
        groupBy,
        collapsedGroups: changed
          ? recordCollapsedGroupChanges(collapsedGroups, new Set(kept), collapsedGroups)
          : collapsedGroups
      })
    },

    collapsedGroups: new Set<string>(),
    toggleCollapsedGroup: (key, botFolderOrigins) =>
      set((s) => {
        const next = toggleCollapsedGroupSet(s.collapsedGroups, key)
        window.api.ui
          .set({
            collapsedGroups: [...next],
            ...(botFolderOrigins && !isMainWindow() && { botFolderOrigins })
          })
          .catch(console.error)
        return { collapsedGroups: next }
      }),
    setCollapsedGroups: (keys, botFolderOrigins) => {
      set({ collapsedGroups: keys })
      window.api.ui
        .set({
          collapsedGroups: [...keys],
          ...(botFolderOrigins && !isMainWindow() && { botFolderOrigins })
        })
        .catch(console.error)
    }
  }
}
