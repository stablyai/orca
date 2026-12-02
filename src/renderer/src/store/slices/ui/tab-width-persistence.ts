import {
  clampTabWidth,
  withTabWidth,
  type TabWidthChanges
} from '../../../../../shared/tab-strip-width'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'

type PendingTabWidth = { width: number | null; seq: number }

// Unacknowledged edits; hydration replays them so a broadcast or failed write cannot revert a resize.
const pendingByTabId = new Map<string, PendingTabWidth>()
let nextSeq = 0

/** Sends one tab's width as a per-tab patch instead of the whole map, so main can merge concurrent clients. */
export function persistTabWidthChange(tabId: string, width: number | null): void {
  const ui = typeof window === 'undefined' ? undefined : window.api?.ui
  const send = ui?.setWithAck ?? ui?.set
  if (!send) {
    return
  }
  pendingByTabId.delete(tabId)
  pendingByTabId.set(tabId, { width, seq: ++nextSeq })
  // Rejected patches stay pending and ride along with the next edit; no auto-retry.
  const sent = new Map(pendingByTabId)
  const acknowledge = (): void => {
    for (const [sentTabId, { seq }] of sent) {
      if (pendingByTabId.get(sentTabId)?.seq === seq) {
        pendingByTabId.delete(sentTabId)
      }
    }
  }
  try {
    void Promise.resolve(send({ tabWidthsById: pendingTabWidthChanges() })).then(
      acknowledge,
      () => {}
    )
  } catch {
    // Kept pending for the next edit.
  }
}

export function pendingTabWidthChanges(): TabWidthChanges {
  return Object.fromEntries([...pendingByTabId].map(([tabId, { width }]) => [tabId, width]))
}

export function createUiTabWidthPreferenceActions(
  set: UISliceSet,
  get: UISliceGet
): Pick<UISlice, 'tabWidthsById' | 'setTabWidth'> {
  return {
    tabWidthsById: {},
    setTabWidth: (tabId, width) => {
      const normalized = width === null ? null : clampTabWidth(width)
      if ((get().tabWidthsById[tabId] ?? null) === normalized) {
        return
      }
      set((s) => ({ tabWidthsById: withTabWidth(s.tabWidthsById, tabId, normalized) }))
      persistTabWidthChange(tabId, normalized)
    }
  }
}
