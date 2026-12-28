import type { PendingEditorReveal } from '../types/pending-editor-reveal'
import type { AppState } from '../../../types'

export let nextEditorFocusRequestToken = 0

export function takeNextEditorFocusRequestToken(): number {
  return ++nextEditorFocusRequestToken
}

const pendingEditorLineRevealFrameIds = new Set<number>()

export function cancelPendingEditorLineRevealFrames(): void {
  if (typeof cancelAnimationFrame === 'function') {
    for (const frameId of pendingEditorLineRevealFrameIds) {
      cancelAnimationFrame(frameId)
    }
  }
  pendingEditorLineRevealFrameIds.clear()
}

function trackEditorLineRevealFrameId(frameId: number): void {
  pendingEditorLineRevealFrameIds.add(frameId)
}

function requestTrackedEditorLineRevealFrame(callback: FrameRequestCallback): void {
  let completed = false
  let frameId: number | undefined
  frameId = requestAnimationFrame((timestamp) => {
    completed = true
    if (frameId !== undefined) {
      pendingEditorLineRevealFrameIds.delete(frameId)
    }
    callback(timestamp)
  })
  if (!completed) {
    trackEditorLineRevealFrameId(frameId)
  }
}

/** Publishes a jump two frames from now, in place of any earlier one. */
export function scheduleEditorReveal(get: () => AppState, publish: () => void): void {
  // Why: openFile may remount Monaco async; the reveal must land after remount or the old editor clears it.
  cancelPendingEditorLineRevealFrames()
  get().setPendingEditorReveal(null)
  requestTrackedEditorLineRevealFrame(() => requestTrackedEditorLineRevealFrame(publish))
}

export function scheduleEditorLineReveal(
  get: () => AppState,
  filePath: string,
  line: number,
  column?: number,
  fileId?: string,
  options?: Pick<PendingEditorReveal, 'viewStateId' | 'canApply' | 'onApplied'> & {
    beforePublish?: () => void
  }
): void {
  scheduleEditorReveal(get, () => {
    if (options?.canApply?.() === false) {
      return
    }
    const { beforePublish, ...revealOptions } = options ?? {}
    beforePublish?.()
    get().setPendingEditorReveal({
      filePath,
      fileId,
      line,
      column: column ?? 1,
      matchLength: 0,
      ...revealOptions
    })
  })
}
