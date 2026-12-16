import type { PendingEditorReveal } from '../types/pending-editor-reveal'
import type { AppState } from '../../../types'
import '../types/pending-editor-reveal'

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
  // Why: openFile may remount Monaco async; the reveal must land after remount or the old editor clears it.
  cancelPendingEditorLineRevealFrames()
  get().setPendingEditorReveal(null)
  requestTrackedEditorLineRevealFrame(() => {
    requestTrackedEditorLineRevealFrame(() => {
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
  })
}

/** `scheduleEditorLineReveal` bound to a link's request, so a reveal the link scheduled lands only
 *  while the link is still current. A later open can replace the link without cancelling its frames. */
export function scheduleEditorLineRevealWhile(
  isCurrent: (() => boolean) | undefined
): typeof scheduleEditorLineReveal {
  if (!isCurrent) {
    return scheduleEditorLineReveal
  }
  return (get, filePath, line, column, fileId, options) =>
    scheduleEditorLineReveal(get, filePath, line, column, fileId, {
      ...options,
      canApply: () => isCurrent() && options?.canApply?.() !== false
    })
}
