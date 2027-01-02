import { useLayoutEffect, useState } from 'react'

/** Match desktop's 48ms coalesce window; mobile text reveal already interpolates smoothly at 30fps over 180ms. */
const STREAMED_TEXT_COALESCE_MS = 48
/** Still inside the 180ms reveal, so words keep coming while a slow phone draws half as often. */
const SLOW_STREAMED_TEXT_COALESCE_MS = 120
const FRAME_MS = 16

/** How long streamed text waits to merge: longer once drawing the last update took over a frame. */
export function useStreamedTextPace(drawn: unknown): {
  applied: (live: boolean) => void
  committed: () => void
  ms: () => number
} {
  const [pace] = useState(() => {
    let appliedAt: number | null = null
    let slow = false
    return {
      // An event can leave the chat as it was; what is drawn next is not timed from it.
      applied: (live: boolean) => {
        appliedAt = live ? performance.now() : null
      },
      committed: () => {
        if (appliedAt !== null) {
          slow = performance.now() - appliedAt > FRAME_MS
          appliedAt = null
        }
      },
      ms: () => (slow ? SLOW_STREAMED_TEXT_COALESCE_MS : STREAMED_TEXT_COALESCE_MS)
    }
  })
  useLayoutEffect(() => pace.committed(), [drawn, pace])
  return pace
}
