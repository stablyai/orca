import type { MutableRefObject } from 'react'

export function cancelBrowserSessionCookieScrollFrames(frameIds: MutableRefObject<number[]>): void {
  for (const frameId of frameIds.current) {
    cancelAnimationFrame(frameId)
  }
  frameIds.current = []
}
