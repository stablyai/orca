/** The usage widget's tap: which desktop it showed, if any. */
export type UsageRefreshRequest = { id: number; hostId: string | null }

/** A widget tap not yet served: its desktop, and whether the tab was pointed at it. */
export type PendingUsageRefresh = { hostId: string | null; picked: boolean }

export type UsageRefreshStep = {
  pending: PendingUsageRefresh | null
  /** Persist this desktop as the tab's pick, so another one connecting first can't take its place. */
  pick: string | null
  refresh: boolean
}

/** The widget's desktop is picked once, then refreshed when shown and connected. A desktop confirmed
 * unpaired falls back to refreshing the one shown; until a catalog read succeeds nothing is confirmed. */
export function nextUsageRefreshStep(
  pending: PendingUsageRefresh,
  input: {
    /** Null until the paired-desktop catalog was read successfully. */
    pairedHostIds: readonly string[] | null
    selectableHostIds: readonly string[]
    shownHostId: string | null
    connected: boolean
  }
): UsageRefreshStep {
  const wait = { pending, pick: null, refresh: false }
  let next = pending
  let pick: string | null = null
  if (next.hostId != null) {
    if (input.pairedHostIds === null) {
      return wait
    }
    if (!input.pairedHostIds.includes(next.hostId)) {
      next = { hostId: null, picked: false }
    } else if (!next.picked) {
      // A paired desktop without credentials yet isn't selectable; wait until it is.
      if (!input.selectableHostIds.includes(next.hostId)) {
        return wait
      }
      next = { hostId: next.hostId, picked: true }
      pick = next.hostId
    }
    if (next.hostId != null && input.shownHostId !== next.hostId) {
      return { pending: next, pick, refresh: false }
    }
  }
  return input.connected
    ? { pending: null, pick, refresh: true }
    : { pending: next, pick, refresh: false }
}
