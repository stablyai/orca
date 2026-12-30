import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'

type WindowDragFacts = { kind?: string; lateReleaseMs?: number }

// One pointer, so at most one drag; null until it has left the window.
let drag: WindowDragFacts | null = null

export function noteWindowDragLeft(facts?: WindowDragFacts): void {
  drag = { ...drag, ...facts }
}

export function noteLateRelease(lateReleaseMs: number): void {
  if (drag) {
    drag.lateReleaseMs = lateReleaseMs
  }
}

/** Hands the drag over to a drop still to be answered. Only its first reason is logged. */
export function takeWindowDrag(outsidePx?: number): (reason: string) => void {
  const facts = { ...drag, ...(outsidePx === undefined ? {} : { outsidePx }) }
  drag = null
  let ended = false
  return (reason) => {
    if (!ended) {
      ended = true
      recordRendererCrashBreadcrumb('window_drag_ended', { reason, ...facts })
    }
  }
}

/** Logs why a drag that had left this window ended without a drop; any other drag logs nothing. */
export function endWindowDrag(reason: string): void {
  if (drag) {
    takeWindowDrag()(reason)
  }
}
