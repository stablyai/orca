/** Drop hidden renderer delivery after model ingestion; reveal restores a snapshot, while sidecar interest keeps raw bytes flowing. */
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { HIDDEN_OUTPUT_ACTIVITY_NOTICE_INTERVAL_MS } from '#shared/terminal/replay/pty-model-restore-marker'
import {
  ensureHiddenDeliveryRecord,
  hiddenDeliveryRecords,
  releaseIdleHiddenDeliveryRecord,
  type HiddenDeliveryRecord
} from './pty-hidden-delivery-record'
import {
  appendHiddenPtyTail,
  discardHiddenPtyTail,
  startHiddenPtyTail,
  takeHiddenPtyTail,
  type HiddenTailChunk,
  type RetainedHiddenPtyTail
} from './pty-hidden-delivery-tail'
import { visibleRendererPtys, visibleRendererPtySince } from './visibility-state'

export type HiddenPtyDeliveryGateSettings = Pick<
  GlobalSettings,
  | 'terminalMainSideEffectAuthority'
  | 'terminalHiddenDeliveryGate'
  | 'terminalHiddenOutputTailReplay'
>

export type HiddenRendererPtyReveal = {
  droppedWhileHidden: boolean
  hiddenDropEpisode?: number
  restoreMarkerWithheld?: true
  hiddenTail?: RetainedHiddenPtyTail
  droppedInlineImage?: true
}

// Drops after reveal start a new episode so an older snapshot ACK cannot retire a newer gap.
let nextHiddenDropEpisode = 1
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
  ensureHiddenDeliveryRecord(id).hidden = true
}

/** Reveal reads the latch without retiring it: the marker may reach no handler. The caller owns telling the renderer about a withheld episode. */
export function unmarkHiddenRendererPty(id: string): HiddenRendererPtyReveal {
  const record = hiddenDeliveryRecords.get(id)
  if (!record) {
    return { droppedWhileHidden: false }
  }
  // A revealed pane replays what it missed without answering it, like a layout reveal.
  if (record.hidden && visibleRendererPtys.has(id)) {
    visibleRendererPtySince.set(id, performance.now())
  }
  record.hidden = false
  record.runtimeOwned = false
  record.lastActivityNoticeAt = undefined
  const latch = record.dropLatch
  const hiddenTail = takeHiddenPtyTail(id)
  if (!latch) {
    releaseIdleHiddenDeliveryRecord(id, record)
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
  const latch = hiddenDeliveryRecords.get(id)?.dropLatch
  if (!latch?.markerWithheld) {
    return undefined
  }
  discardHiddenPtyTail(id)
  delete latch.markerWithheld
  return latch.episode
}

/** Only a mounted pane's hidden claim proves a live view; a parked tab's watcher has no terminal. */
export function isHiddenRendererPaneMounted(id: string): boolean {
  const record = hiddenDeliveryRecords.get(id)
  return record !== undefined && record.claimedByPane && record.retainsTail
}

/** Only a painted-restore ACK for the revealed episode can retire its drop memory. */
export function consumeHiddenRendererPtyDropMemory(id: string, hiddenDropEpisode?: number): void {
  const record = hiddenDeliveryRecords.get(id)
  const latch = record?.dropLatch
  if (record && latch?.state === 'awaiting-paint' && latch.episode === hiddenDropEpisode) {
    record.dropLatch = undefined
    releaseIdleHiddenDeliveryRecord(id, record)
  }
}

export function isHiddenRendererPty(id: string): boolean {
  return hiddenDeliveryRecords.get(id)?.hidden === true
}

export function markRuntimeOwnedHiddenRendererPty(id: string): void {
  const record = ensureHiddenDeliveryRecord(id)
  record.hidden = true
  record.runtimeOwned = true
  // The next drop or the reveal reports the episode whose marker was withheld.
  discardHiddenPtyTail(id)
}

export function isRuntimeOwnedHiddenRendererPty(id: string): boolean {
  return hiddenDeliveryRecords.get(id)?.runtimeOwned === true
}

export function setRendererHiddenClaim(
  id: string,
  hidden: boolean,
  retainGraphics = false,
  retainTail = false
): void {
  const record = hidden ? ensureHiddenDeliveryRecord(id) : hiddenDeliveryRecords.get(id)
  if (!record) {
    return
  }
  record.claimedByPane = hidden
  record.retainsGraphics = hidden && retainGraphics
  record.retainsTail = hidden && retainTail
  if (!hidden) {
    releaseIdleHiddenDeliveryRecord(id, record)
  }
}

export function isRendererRetainingGraphics(id: string): boolean {
  return hiddenDeliveryRecords.get(id)?.retainsGraphics === true
}

/** A visible view reveals a runtime mark unless its renderer still claims the PTY hidden. */
export function shouldVisibleViewRevealHiddenRendererPty(id: string): boolean {
  const record = hiddenDeliveryRecords.get(id)
  return record !== undefined && record.runtimeOwned && !record.claimedByPane
}

export function recordVisibleReportUnhideEpisode(id: string, episode: number): void {
  ensureHiddenDeliveryRecord(id).visibleReportUnhideEpisode = episode
}

export function takeVisibleReportUnhideEpisode(id: string): number | undefined {
  const record = hiddenDeliveryRecords.get(id)
  const episode = record?.visibleReportUnhideEpisode
  if (record && episode !== undefined) {
    record.visibleReportUnhideEpisode = undefined
    releaseIdleHiddenDeliveryRecord(id, record)
  }
  return episode
}

/** Include hidden PTYs in diagnostics even when all bytes were dropped before send accounting. */
export function getHiddenRendererPtyIds(): string[] {
  return [...hiddenDeliveryRecords].flatMap(([id, record]) => (record.hidden ? [id] : []))
}

/** Renderer-side ref-counted interest, surfaced as boolean transitions. */
export function setRendererPtyDeliveryInterest(id: string, interested: boolean): void {
  if (interested) {
    ensureHiddenDeliveryRecord(id).hasInterest = true
    return
  }
  const record = hiddenDeliveryRecords.get(id)
  if (record) {
    record.hasInterest = false
    releaseIdleHiddenDeliveryRecord(id, record)
  }
}

export function shouldDropHiddenRendererPtyData(
  id: string,
  settings: HiddenPtyDeliveryGateSettings | null | undefined
): boolean {
  if (!isHiddenPtyDeliveryGateEnabled(settings)) {
    return false
  }
  const record = hiddenDeliveryRecords.get(id)
  return record !== undefined && record.hidden && !record.retainsGraphics && !record.hasInterest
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
  const record = ensureHiddenDeliveryRecord(id)
  const lastNoticeAt = record.lastActivityNoticeAt
  // Leading edge: the first output after a quiet spell is reported at once.
  const shouldEmitActivityNotice =
    printed &&
    (lastNoticeAt === undefined || now - lastNoticeAt >= HIDDEN_OUTPUT_ACTIVITY_NOTICE_INTERVAL_MS)
  if (shouldEmitActivityNotice) {
    record.lastActivityNoticeAt = now
  }
  const retainable =
    tailChunk !== undefined && record.claimedByPane && record.retainsTail && !record.runtimeOwned
  const latch = record.dropLatch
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
  record.dropLatch = {
    state: 'unrevealed',
    episode,
    ...(markerWithheld ? { markerWithheld } : {}),
    // An episode hidden again before its restore painted still owes its image.
    ...(drewInlineImage || latch?.droppedInlineImage ? { droppedInlineImage: true } : {})
  }
  return {
    shouldEmitRestoreMarker: !markerWithheld,
    hiddenDropEpisode: episode,
    shouldEmitActivityNotice
  }
}

export function hiddenRendererPtyDropEpisode(id: string): number | undefined {
  return hiddenDeliveryRecords.get(id)?.dropLatch?.episode
}

export function hiddenRendererPtyOwesInlineImage(id: string): boolean {
  return hiddenDeliveryRecords.get(id)?.dropLatch?.droppedInlineImage === true
}

/** Appends every PTY ID with renderer-owned hidden-gate state matching the predicate. */
export function collectRendererScopedHiddenPtyIdsForPredicate(
  shouldCollect: (id: string) => boolean,
  into: Set<string>
): void {
  for (const [id, record] of hiddenDeliveryRecords) {
    const isRendererScoped =
      record.hidden ||
      record.lastActivityNoticeAt !== undefined ||
      record.hasInterest ||
      record.claimedByPane ||
      record.retainsGraphics ||
      record.retainsTail ||
      record.visibleReportUnhideEpisode !== undefined
    if (isRendererScoped && shouldCollect(id)) {
      into.add(id)
    }
  }
}

/** Reload/close of one window clears renderer-owned marks only for PTYs held by that window. */
export function resetRendererScopedHiddenPtyDeliveryStateForPredicate(
  shouldReset: (id: string) => boolean
): boolean {
  let policyChanged = false
  for (const [id, record] of hiddenDeliveryRecords) {
    if (!shouldReset(id)) {
      continue
    }
    policyChanged ||= record.hidden || record.hasInterest || record.retainsGraphics
    record.hidden = record.runtimeOwned
    releasePaneClaims(record)
    // The dead page's xterm is gone, so its tail has nothing to continue; the episode restores from a snapshot.
    discardHiddenPtyTail(id)
    delete record.dropLatch?.markerWithheld
    releaseIdleHiddenDeliveryRecord(id, record)
  }
  return policyChanged
}

/** Detaches the outgoing window's hidden/interest claims when a PTY moves to another window. */
export function detachPtyHiddenGateStateForWindowMove(id: string): boolean {
  const record = hiddenDeliveryRecords.get(id)
  if (!record) {
    return false
  }
  const unmarksHidden = record.hidden && !record.runtimeOwned
  const changed = unmarksHidden || record.hasInterest || record.retainsGraphics
  releasePaneClaims(record)
  discardHiddenPtyTail(id)
  delete record.dropLatch?.markerWithheld
  if (unmarksHidden) {
    unmarkHiddenRendererPty(id)
  } else {
    releaseIdleHiddenDeliveryRecord(id, record)
  }
  return changed
}

function releasePaneClaims(record: HiddenDeliveryRecord): void {
  record.hasInterest = false
  record.claimedByPane = false
  record.retainsGraphics = false
  record.retainsTail = false
  record.visibleReportUnhideEpisode = undefined
  record.lastActivityNoticeAt = undefined
}

export function clearHiddenRendererPtyDeliveryState(id: string): void {
  discardHiddenPtyTail(id)
  hiddenDeliveryRecords.delete(id)
}

export type HiddenRendererPtyDeliveryDebug = {
  hiddenDeliveryGatedPtyCount: number
  deliveryInterestPtyCount: number
  hiddenDeliveryDroppedChars: number
  hiddenDeliveryDroppedChunks: number
}

export function getHiddenRendererPtyDeliveryDebug(): HiddenRendererPtyDeliveryDebug {
  const records = [...hiddenDeliveryRecords.values()]
  return {
    hiddenDeliveryGatedPtyCount: records.filter((record) => record.hidden).length,
    deliveryInterestPtyCount: records.filter((record) => record.hasInterest).length,
    hiddenDeliveryDroppedChars: droppedHiddenDeliveryChars,
    hiddenDeliveryDroppedChunks: droppedHiddenDeliveryChunks
  }
}

export function resetHiddenRendererPtyDeliveryDebugCounters(): void {
  droppedHiddenDeliveryChars = 0
  droppedHiddenDeliveryChunks = 0
}

export function _resetHiddenRendererPtyDeliveryGateForTest(): void {
  for (const id of hiddenDeliveryRecords.keys()) {
    clearHiddenRendererPtyDeliveryState(id)
  }
  resetHiddenRendererPtyDeliveryDebugCounters()
}
