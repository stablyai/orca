// Which inbox rows are picked for a bulk action. An external store, so ticking one checkbox re-renders that row
// and the toolbar only, not the whole (possibly 2,000-row) list.
import { useSyncExternalStore } from 'react'

export type ActivityInboxSelection = {
  subscribe: (listener: () => void) => () => void
  keys: () => ReadonlySet<string>
  /** Toggles one row; `range` extends from the last toggled row over the pickable rows between. */
  toggle: (key: string, range: boolean) => void
  set: (keys: Iterable<string>) => void
  clear: () => void
  /** The pickable rows in list order; drops picks and the range anchor when their rows leave. */
  setPickable: (keys: readonly string[]) => void
}

const EMPTY: ReadonlySet<string> = new Set()

export function createActivityInboxSelection(): ActivityInboxSelection {
  let picked: ReadonlySet<string> = EMPTY
  let pickable: readonly string[] = []
  let anchor: string | null = null
  const listeners = new Set<() => void>()
  const commit = (next: ReadonlySet<string>): void => {
    if (next === picked) {
      return
    }
    picked = next
    listeners.forEach((listener) => listener())
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    keys: () => picked,
    toggle: (key, range) => {
      const from = range && anchor !== null ? pickable.indexOf(anchor) : -1
      const to = pickable.indexOf(key)
      const next = new Set(picked)
      if (from !== -1 && to !== -1) {
        const [start, end] = from <= to ? [from, to] : [to, from]
        for (let index = start; index <= end; index++) {
          next.add(pickable[index])
        }
      } else if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      anchor = key
      commit(next)
    },
    set: (keys) => {
      const next = new Set(keys)
      commit(next.size === 0 ? EMPTY : next)
    },
    clear: () => {
      anchor = null
      commit(EMPTY)
    },
    setPickable: (keys) => {
      pickable = keys
      if (anchor !== null && !keys.includes(anchor)) {
        anchor = null
      }
      if (picked.size === 0) {
        return
      }
      const live = new Set(keys)
      let next: Set<string> | null = null
      for (const key of picked) {
        if (!live.has(key)) {
          next ??= new Set(picked)
          next.delete(key)
        }
      }
      if (next) {
        commit(next.size === 0 ? EMPTY : next)
      }
    }
  }
}

export function useActivityInboxPicked(selection: ActivityInboxSelection, key: string): boolean {
  return useSyncExternalStore(selection.subscribe, () => selection.keys().has(key))
}

export function useActivityInboxPickedKeys(selection: ActivityInboxSelection): ReadonlySet<string> {
  return useSyncExternalStore(selection.subscribe, selection.keys)
}
