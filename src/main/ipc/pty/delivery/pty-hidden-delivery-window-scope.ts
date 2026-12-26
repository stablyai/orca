import type { RetainedHiddenPtyTail } from './pty-hidden-delivery-tail'

export type HiddenPtyDropLatch = {
  state: 'unrevealed' | 'awaiting-paint'
  episode: number
  /** Every drop of an unrevealed episode sits in its retained tail, so the renderer has not been told yet. */
  markerWithheld?: true
  droppedInlineImage?: true
}

export type HiddenRendererPtyReveal = {
  droppedWhileHidden: boolean
  hiddenDropEpisode?: number
  restoreMarkerWithheld?: true
  hiddenTail?: RetainedHiddenPtyTail
  droppedInlineImage?: true
}

export type HiddenPtyGateCollections = {
  readonly hiddenRendererPtys: Set<string>
  readonly lastHiddenOutputActivityNoticeAt: Map<string, number>
  readonly deliveryInterestRendererPtys: Set<string>
  readonly rendererClaimedHiddenPtys: Set<string>
  readonly rendererRetainingGraphicsPtys: Set<string>
  readonly rendererRetainingTailPtys: Set<string>
  readonly visibleReportUnhideEpisodes: Map<string, number>
  readonly runtimeOwnedHiddenRendererPtys: Set<string>
  readonly droppedSinceHiddenPtys: Map<string, HiddenPtyDropLatch>
}

/** Appends every PTY ID with renderer-owned hidden-gate state matching the predicate. */
export function collectHiddenPtyIdsForWindowPredicate(
  state: HiddenPtyGateCollections,
  shouldCollect: (id: string) => boolean,
  into: Set<string>
): void {
  const sources: readonly Iterable<string>[] = [
    state.hiddenRendererPtys,
    state.lastHiddenOutputActivityNoticeAt.keys(),
    state.deliveryInterestRendererPtys,
    state.rendererClaimedHiddenPtys,
    state.rendererRetainingGraphicsPtys,
    state.rendererRetainingTailPtys,
    state.visibleReportUnhideEpisodes.keys()
  ]
  for (const source of sources) {
    for (const id of source) {
      if (shouldCollect(id)) {
        into.add(id)
      }
    }
  }
}

/** Reload/close of one window clears renderer-owned marks only for PTYs held by that window. */
export function resetHiddenPtyDeliveryStateForWindowPredicate(
  state: HiddenPtyGateCollections,
  shouldReset: (id: string) => boolean,
  discardTail: (id: string) => void
): boolean {
  let policyChanged = false
  const policySets = [
    state.hiddenRendererPtys,
    state.deliveryInterestRendererPtys,
    state.rendererRetainingGraphicsPtys
  ]
  for (const set of policySets) {
    for (const id of set) {
      if (shouldReset(id)) {
        set.delete(id)
        policyChanged = true
      }
    }
  }
  const nonPolicyKeys: readonly (Set<string> | Map<string, unknown>)[] = [
    state.lastHiddenOutputActivityNoticeAt,
    state.rendererClaimedHiddenPtys,
    state.rendererRetainingTailPtys,
    state.visibleReportUnhideEpisodes
  ]
  for (const collection of nonPolicyKeys) {
    for (const id of collection.keys()) {
      if (shouldReset(id)) {
        collection.delete(id)
      }
    }
  }
  // The dead page's xterm is gone, so its tails have nothing to continue; the episodes restore from a snapshot.
  for (const [id, latch] of state.droppedSinceHiddenPtys) {
    if (shouldReset(id)) {
      discardTail(id)
      delete latch.markerWithheld
    }
  }
  for (const id of state.runtimeOwnedHiddenRendererPtys) {
    state.hiddenRendererPtys.add(id)
  }
  return policyChanged
}

/** Detaches the outgoing window's hidden/interest claims when a PTY moves to another window. */
export function detachPtyHiddenGateStateForMove(
  state: HiddenPtyGateCollections,
  id: string,
  unmarkHidden: (id: string) => void,
  discardTail: (id: string) => void
): boolean {
  const hadInterest = state.deliveryInterestRendererPtys.delete(id)
  const hadRetain = state.rendererRetainingGraphicsPtys.delete(id)
  state.rendererRetainingTailPtys.delete(id)
  state.rendererClaimedHiddenPtys.delete(id)
  state.visibleReportUnhideEpisodes.delete(id)
  state.lastHiddenOutputActivityNoticeAt.delete(id)
  discardTail(id)
  const latch = state.droppedSinceHiddenPtys.get(id)
  if (latch) {
    delete latch.markerWithheld
  }
  let unmarkedHidden = false
  if (!state.runtimeOwnedHiddenRendererPtys.has(id) && state.hiddenRendererPtys.has(id)) {
    unmarkHidden(id)
    unmarkedHidden = true
  }
  return hadInterest || hadRetain || unmarkedHidden
}

export function clearHiddenPtyGateCollections(
  state: HiddenPtyGateCollections,
  id: string,
  discardTail: (id: string) => void,
  clearBoundary: (id: string) => void
): void {
  state.hiddenRendererPtys.delete(id)
  state.lastHiddenOutputActivityNoticeAt.delete(id)
  state.runtimeOwnedHiddenRendererPtys.delete(id)
  state.rendererClaimedHiddenPtys.delete(id)
  state.rendererRetainingGraphicsPtys.delete(id)
  state.rendererRetainingTailPtys.delete(id)
  state.visibleReportUnhideEpisodes.delete(id)
  state.deliveryInterestRendererPtys.delete(id)
  state.droppedSinceHiddenPtys.delete(id)
  discardTail(id)
  clearBoundary(id)
}
