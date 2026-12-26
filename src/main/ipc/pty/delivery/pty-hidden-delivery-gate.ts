/** Drop hidden renderer delivery after model ingestion; reveal restores a snapshot, while sidecar interest keeps raw bytes flowing. */
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HIDDEN_OUTPUT_ACTIVITY_NOTICE_INTERVAL_MS } from '../../../../shared/terminal/replay/pty-model-restore-marker'
import { _resetPtyEscapeBoundaryForTest, clearPtyEscapeBoundary } from './pty-escape-boundary'
import {
  appendHiddenPtyTail,
  clearHiddenPtyTails,
  discardHiddenPtyTail,
  startHiddenPtyTail,
  takeHiddenPtyTail,
  type HiddenTailChunk
} from './pty-hidden-delivery-tail'
import {
  clearHiddenPtyGateCollections,
  collectHiddenPtyIdsForWindowPredicate,
  detachPtyHiddenGateStateForMove,
  resetHiddenPtyDeliveryStateForWindowPredicate,
  type HiddenPtyDropLatch,
  type HiddenRendererPtyReveal
} from './pty-hidden-delivery-window-scope'
import { visibleRendererPtys, visibleRendererPtySince } from './visibility-state'

export type HiddenPtyDeliveryGateSettings = Pick<
  GlobalSettings,
  | 'terminalMainSideEffectAuthority'
  | 'terminalHiddenDeliveryGate'
  | 'terminalHiddenOutputTailReplay'
>

const hiddenRendererPtys = new Set<string>()
// Sidecar consumers need live bytes even without a visible terminal view.
const deliveryInterestRendererPtys = new Set<string>()
// Keep drop memory until painted-restore ACK or teardown; reveal markers may reach no handler.
// Drops after reveal start a new episode so an older snapshot ACK cannot retire a newer gap.
const droppedSinceHiddenPtys = new Map<string, HiddenPtyDropLatch>()
let nextHiddenDropEpisode = 1
// Runtime spawns have no view to re-mark them after reload; retain their mark until visible mount or teardown.
const runtimeOwnedHiddenRendererPtys = new Set<string>()
// A pane's own hidden claim outranks its visible report; only its release may reveal the PTY.
const rendererClaimedHiddenPtys = new Set<string>()
const rendererRetainingGraphicsPtys = new Set<string>()
// Only still-mounted panes can replay a delta; parked watchers cannot and must not hold tail budget.
const rendererRetainingTailPtys = new Set<string>()
// A visible report already sent this episode's 'unhide'; the pane's follow-up release must not resend it mid-restore.
const visibleReportUnhideEpisodes = new Map<string, number>()

// Hidden bytes never reach the renderer, so its agent-exit watch learns about output only from this throttled notice.
const lastHiddenOutputActivityNoticeAt = new Map<string, number>()

let droppedHiddenDeliveryChars = 0
let droppedHiddenDeliveryChunks = 0

export function isHiddenPtyDeliveryGateEnabled(
  settings: HiddenPtyDeliveryGateSettings | null | undefined
): boolean {
  return (
    settings?.terminalMainSideEffectAuthority !== false &&
    settings?.terminalHiddenDeliveryGate !== false
  )
}

export function isHiddenPtyTailReplayEnabled(
  settings: HiddenPtyDeliveryGateSettings | null | undefined
): boolean {
  return (
    isHiddenPtyDeliveryGateEnabled(settings) && settings?.terminalHiddenOutputTailReplay !== false
  )
}

/** Re-marking must preserve drop memory across hidden remounts and renderer reloads. */
export function markHiddenRendererPty(id: string): void {
  hiddenRendererPtys.add(id)
}

/** Reveal reads the latch without retiring it: the marker may reach no handler. The caller owns telling the renderer about a withheld episode. */
export function unmarkHiddenRendererPty(id: string): HiddenRendererPtyReveal {
  // A revealed pane replays what it missed without answering it, like a layout reveal.
  if (hiddenRendererPtys.delete(id) && visibleRendererPtys.has(id)) {
    visibleRendererPtySince.set(id, performance.now())
  }
  lastHiddenOutputActivityNoticeAt.delete(id)
  runtimeOwnedHiddenRendererPtys.delete(id)
  const latch = droppedSinceHiddenPtys.get(id)
  const hiddenTail = takeHiddenPtyTail(id)
  if (!latch) {
    return { droppedWhileHidden: false }
  }
  latch.state = 'awaiting-paint'
  const restoreMarkerWithheld = latch.markerWithheld
  delete latch.markerWithheld
  return {
    droppedWhileHidden: true,
    hiddenDropEpisode: latch.episode,
    ...(restoreMarkerWithheld ? { restoreMarkerWithheld } : {}),
    ...(restoreMarkerWithheld && hiddenTail ? { hiddenTail } : {}),
    ...(latch.droppedInlineImage ? { droppedInlineImage: true } : {})
  }
}

/** Ends tail retention for an episode whose bytes can no longer be replayed in full; returns the episode whose 'hidden-drop' marker is now owed. */
export function releaseWithheldHiddenDropMarker(id: string): number | undefined {
  const latch = droppedSinceHiddenPtys.get(id)
  if (!latch?.markerWithheld) {
    return undefined
  }
  discardHiddenPtyTail(id)
  delete latch.markerWithheld
  return latch.episode
}

/** Only a mounted pane's hidden claim proves a live view; a parked tab's watcher has no terminal. */
export function isHiddenRendererPaneMounted(id: string): boolean {
  return rendererClaimedHiddenPtys.has(id) && rendererRetainingTailPtys.has(id)
}

function canRetainHiddenTail(id: string): boolean {
  return isHiddenRendererPaneMounted(id) && !runtimeOwnedHiddenRendererPtys.has(id)
}

/** Only a painted-restore ACK for the revealed episode can retire its drop memory. */
export function consumeHiddenRendererPtyDropMemory(id: string, hiddenDropEpisode?: number): void {
  const latch = droppedSinceHiddenPtys.get(id)
  if (latch?.state === 'awaiting-paint' && latch.episode === hiddenDropEpisode) {
    droppedSinceHiddenPtys.delete(id)
  }
}

export function isHiddenRendererPty(id: string): boolean {
  return hiddenRendererPtys.has(id)
}

export function markRuntimeOwnedHiddenRendererPty(id: string): void {
  hiddenRendererPtys.add(id)
  runtimeOwnedHiddenRendererPtys.add(id)
  // The next drop or the reveal reports the episode whose marker was withheld.
  discardHiddenPtyTail(id)
}

export function isRuntimeOwnedHiddenRendererPty(id: string): boolean {
  return runtimeOwnedHiddenRendererPtys.has(id)
}

export function setRendererHiddenClaim(
  id: string,
  hidden: boolean,
  retainGraphics = false,
  retainTail = false
): void {
  if (hidden && retainGraphics) {
    rendererRetainingGraphicsPtys.add(id)
  } else {
    rendererRetainingGraphicsPtys.delete(id)
  }
  if (hidden && retainTail) {
    rendererRetainingTailPtys.add(id)
  } else {
    rendererRetainingTailPtys.delete(id)
  }
  if (hidden) {
    rendererClaimedHiddenPtys.add(id)
  } else {
    rendererClaimedHiddenPtys.delete(id)
  }
}

export function isRendererRetainingGraphics(id: string): boolean {
  return rendererRetainingGraphicsPtys.has(id)
}

/** A visible view reveals a runtime mark unless its renderer still claims the PTY hidden. */
export function shouldVisibleViewRevealHiddenRendererPty(id: string): boolean {
  return runtimeOwnedHiddenRendererPtys.has(id) && !rendererClaimedHiddenPtys.has(id)
}

export function recordVisibleReportUnhideEpisode(id: string, episode: number): void {
  visibleReportUnhideEpisodes.set(id, episode)
}

export function takeVisibleReportUnhideEpisode(id: string): number | undefined {
  const episode = visibleReportUnhideEpisodes.get(id)
  visibleReportUnhideEpisodes.delete(id)
  return episode
}

/** Include hidden PTYs in diagnostics even when all bytes were dropped before send accounting. */
export function getHiddenRendererPtyIds(): string[] {
  return [...hiddenRendererPtys]
}

/** Renderer-side ref-counted interest, surfaced as boolean transitions. */
export function setRendererPtyDeliveryInterest(id: string, interested: boolean): void {
  if (interested) {
    deliveryInterestRendererPtys.add(id)
  } else {
    deliveryInterestRendererPtys.delete(id)
  }
}

export function shouldDropHiddenRendererPtyData(
  id: string,
  settings: HiddenPtyDeliveryGateSettings | null | undefined
): boolean {
  return (
    isHiddenPtyDeliveryGateEnabled(settings) &&
    hiddenRendererPtys.has(id) &&
    !rendererRetainingGraphicsPtys.has(id) &&
    !deliveryInterestRendererPtys.has(id)
  )
}

/** Request a restore marker on the first drop after retirement or reveal, withheld while `tailChunk` keeps every dropped byte replayable. */
export function recordHiddenRendererPtyDataDrop(
  id: string,
  chars: number,
  printed = chars > 0,
  tailChunk?: HiddenTailChunk,
  drewInlineImage = false
): {
  shouldEmitRestoreMarker: boolean
  hiddenDropEpisode: number
  shouldEmitActivityNotice: boolean
} {
  droppedHiddenDeliveryChars += chars
  droppedHiddenDeliveryChunks += 1
  const now = Date.now()
  const lastNoticeAt = lastHiddenOutputActivityNoticeAt.get(id)
  // Leading edge: the first output after a quiet spell is reported at once.
  const shouldEmitActivityNotice =
    printed &&
    (lastNoticeAt === undefined || now - lastNoticeAt >= HIDDEN_OUTPUT_ACTIVITY_NOTICE_INTERVAL_MS)
  if (shouldEmitActivityNotice) {
    lastHiddenOutputActivityNoticeAt.set(id, now)
  }
  const retainable = tailChunk !== undefined && canRetainHiddenTail(id)
  const latch = droppedSinceHiddenPtys.get(id)
  if (latch?.state === 'unrevealed') {
    // A drop the tail cannot hold makes it a gap: discard it and send the marker this episode still owes.
    const tailBroke =
      latch.markerWithheld === true && !(retainable && appendHiddenPtyTail(id, tailChunk))
    if (tailBroke) {
      discardHiddenPtyTail(id)
      delete latch.markerWithheld
    }
    if (drewInlineImage) {
      latch.droppedInlineImage = true
    }
    return {
      shouldEmitRestoreMarker: tailBroke,
      hiddenDropEpisode: latch.episode,
      shouldEmitActivityNotice
    }
  }
  const episode = nextHiddenDropEpisode++
  const markerWithheld = retainable && startHiddenPtyTail(id, tailChunk)
  droppedSinceHiddenPtys.set(id, {
    state: 'unrevealed',
    episode,
    ...(markerWithheld ? { markerWithheld } : {}),
    // An episode hidden again before its restore painted still owes its image.
    ...(drewInlineImage || latch?.droppedInlineImage ? { droppedInlineImage: true } : {})
  })
  return {
    shouldEmitRestoreMarker: !markerWithheld,
    hiddenDropEpisode: episode,
    shouldEmitActivityNotice
  }
}

export function hiddenRendererPtyDropEpisode(id: string): number | undefined {
  return droppedSinceHiddenPtys.get(id)?.episode
}

export function hiddenRendererPtyOwesInlineImage(id: string): boolean {
  return droppedSinceHiddenPtys.get(id)?.droppedInlineImage === true
}

const hiddenGateState = {
  hiddenRendererPtys,
  lastHiddenOutputActivityNoticeAt,
  deliveryInterestRendererPtys,
  rendererClaimedHiddenPtys,
  rendererRetainingGraphicsPtys,
  rendererRetainingTailPtys,
  visibleReportUnhideEpisodes,
  runtimeOwnedHiddenRendererPtys,
  droppedSinceHiddenPtys
}

/** Appends every PTY ID with renderer-owned hidden-gate state matching the predicate. */
export function collectRendererScopedHiddenPtyIdsForPredicate(
  shouldCollect: (id: string) => boolean,
  into: Set<string>
): void {
  collectHiddenPtyIdsForWindowPredicate(hiddenGateState, shouldCollect, into)
}

/** Reload/close of one window clears renderer-owned marks only for PTYs held by that window. */
export function resetRendererScopedHiddenPtyDeliveryStateForPredicate(
  shouldReset: (id: string) => boolean
): boolean {
  return resetHiddenPtyDeliveryStateForWindowPredicate(
    hiddenGateState,
    shouldReset,
    discardHiddenPtyTail
  )
}

/** Detaches the outgoing window's hidden/interest claims when a PTY moves to another window. */
export function detachPtyHiddenGateStateForWindowMove(id: string): boolean {
  return detachPtyHiddenGateStateForMove(
    hiddenGateState,
    id,
    unmarkHiddenRendererPty,
    discardHiddenPtyTail
  )
}

export function clearHiddenRendererPtyDeliveryState(id: string): void {
  clearHiddenPtyGateCollections(hiddenGateState, id, discardHiddenPtyTail, clearPtyEscapeBoundary)
}

export type HiddenRendererPtyDeliveryDebug = {
  hiddenDeliveryGatedPtyCount: number
  deliveryInterestPtyCount: number
  hiddenDeliveryDroppedChars: number
  hiddenDeliveryDroppedChunks: number
}

export function getHiddenRendererPtyDeliveryDebug(): HiddenRendererPtyDeliveryDebug {
  return {
    hiddenDeliveryGatedPtyCount: hiddenRendererPtys.size,
    deliveryInterestPtyCount: deliveryInterestRendererPtys.size,
    hiddenDeliveryDroppedChars: droppedHiddenDeliveryChars,
    hiddenDeliveryDroppedChunks: droppedHiddenDeliveryChunks
  }
}

export function resetHiddenRendererPtyDeliveryDebugCounters(): void {
  droppedHiddenDeliveryChars = 0
  droppedHiddenDeliveryChunks = 0
}

export function _resetHiddenRendererPtyDeliveryGateForTest(): void {
  hiddenRendererPtys.clear()
  runtimeOwnedHiddenRendererPtys.clear()
  rendererClaimedHiddenPtys.clear()
  rendererRetainingGraphicsPtys.clear()
  rendererRetainingTailPtys.clear()
  visibleReportUnhideEpisodes.clear()
  deliveryInterestRendererPtys.clear()
  droppedSinceHiddenPtys.clear()
  clearHiddenPtyTails()
  _resetPtyEscapeBoundaryForTest()
  resetHiddenRendererPtyDeliveryDebugCounters()
}
