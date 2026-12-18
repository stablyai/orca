import { isPairingLocalCollapsedGroup } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { isGroupByCollapseKey } from '../../../../../shared/sidebar-list/hosts/host-section-collapse'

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

export function pairingLocalGroupFolds(groups: ReadonlySet<string>): string[] {
  return [...groups].filter(isPairingLocalCollapsedGroup)
}

export function changedCollapsedGroupKeys(
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>
): readonly string[] | undefined {
  const change = changes.get(next)
  return change?.from === changes.get(previous)?.token ? change?.keys : undefined
}

export function createGroupPreferenceActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    groupBy: 'repo',
    setGroupBy: (groupBy) => {
      const { groupBy: current, collapsedGroups } = get()
      if (groupBy === current) {
        return
      }
      const kept = [...collapsedGroups].filter(
        (key) => isPairingLocalCollapsedGroup(key) || !isGroupByCollapseKey(key)
      )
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
    toggleCollapsedGroup: (key) =>
      set((s) => {
        const next = toggleCollapsedGroupSet(s.collapsedGroups, key)
        window.api.ui.set({ collapsedGroups: [...next] }).catch(console.error)
        return { collapsedGroups: next }
      }),
    setCollapsedGroups: (keys) => {
      set({ collapsedGroups: keys })
      window.api.ui.set({ collapsedGroups: [...keys] }).catch(console.error)
    }
  }
}
