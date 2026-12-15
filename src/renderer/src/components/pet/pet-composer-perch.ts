import type { PetAgentBaseAnimation, PetDragAnimation } from './pet-agent-state'

/** A chat composer's top edge in viewport CSS pixels. */
export type PetPerchRect = { left: number; top: number; width: number }

/** Where the pet is along the edge (0 = left end, 1 = right end), where it is heading, and how long it still rests. */
export type PetPerchWalk = { t: number; target: number | null; pauseLeftMs: number }

export const PET_PERCH_WALK_SPEED_PX_PER_S = 28
export const PET_PERCH_PAUSE_MS = 2400

export const PET_PERCH_INITIAL_WALK: PetPerchWalk = {
  t: 1,
  target: null,
  pauseLeftMs: PET_PERCH_PAUSE_MS
}

type ViewportRect = { left: number; top: number; width: number; height: number }

/** The edge on top of the composer's whole stack: the tray rows above it when any show, else the composer column
 *  (its notices, joined card and box); null when the composer is not laid out. */
export function composerStackPerchEdge(
  composerColumn: ViewportRect,
  trayColumn: ViewportRect | null
): PetPerchRect | null {
  if (composerColumn.width <= 0 || composerColumn.height <= 0) {
    return null
  }
  const trayShown = trayColumn !== null && trayColumn.height > 0
  return {
    left: composerColumn.left,
    top: trayShown ? Math.min(trayColumn.top, composerColumn.top) : composerColumn.top,
    width: composerColumn.width
  }
}

/** Horizontal room the pet can walk: the edge minus its own width, never negative. */
export function petPerchTrackWidth(rect: PetPerchRect, size: number): number {
  return Math.max(0, rect.width - size)
}

/** Top-left of the `size` square standing on `rect`'s top edge at fraction `t`, kept inside the edge and the viewport top. */
export function petPerchPosition(
  rect: PetPerchRect,
  size: number,
  t: number
): { x: number; y: number } {
  const clampedT = Math.min(1, Math.max(0, t))
  return {
    x: rect.left + clampedT * petPerchTrackWidth(rect, size),
    y: Math.max(0, rect.top - size)
  }
}

/** The end of the edge farther from `t`, so each walk crosses the composer. */
export function nextPetPerchTarget(t: number): number {
  return t < 0.5 ? 1 : 0
}

/** Rests, then walks toward the far end at a fixed speed; a track with no room leaves the walk unchanged. */
export function advancePetPerchWalk(
  walk: PetPerchWalk,
  dtMs: number,
  trackPx: number
): PetPerchWalk {
  if (trackPx <= 0) {
    return walk
  }
  if (walk.target === null) {
    const pauseLeftMs = walk.pauseLeftMs - dtMs
    return pauseLeftMs > 0
      ? { ...walk, pauseLeftMs }
      : { t: walk.t, target: nextPetPerchTarget(walk.t), pauseLeftMs: 0 }
  }
  const step = (PET_PERCH_WALK_SPEED_PX_PER_S * dtMs) / 1000 / trackPx
  const remaining = walk.target - walk.t
  if (Math.abs(remaining) <= step) {
    return { t: walk.target, target: null, pauseLeftMs: PET_PERCH_PAUSE_MS }
  }
  return { ...walk, t: walk.t + Math.sign(remaining) * step }
}

/** The running row for a walk in progress, or null while resting. */
export function petPerchWalkAnimation(walk: PetPerchWalk): PetDragAnimation {
  if (walk.target === null || walk.target === walk.t) {
    return null
  }
  return walk.target > walk.t ? 'running-right' : 'running-left'
}

export type PetPerchWalkGate = {
  baseAnimation: PetAgentBaseAnimation
  dragging: boolean
  hovering: boolean
  documentVisible: boolean
  windowActive: boolean
  reducedMotion: boolean
  trackPx: number
}

/** Walk only while idle, undisturbed, shown, focused, with motion allowed and room on the edge; otherwise the pet stands still. */
export function shouldPetPerchWalk(gate: PetPerchWalkGate): boolean {
  return (
    gate.baseAnimation === 'idle' &&
    !gate.dragging &&
    !gate.hovering &&
    gate.documentVisible &&
    gate.windowActive &&
    !gate.reducedMotion &&
    gate.trackPx > 0
  )
}
