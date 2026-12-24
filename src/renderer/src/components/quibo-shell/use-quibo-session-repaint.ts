import { useEffect } from 'react'

/** Fits and paints a session once it shows, so xterm paints immediately on first open. */
export function useQuiboSessionRepaint(
  sessionVisible: boolean,
  activeWorktreeId: string | null
): void {
  useEffect(() => {
    if (!sessionVisible) {
      return
    }
    let frame2 = 0
    const frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'))
      })
    })
    return () => {
      window.cancelAnimationFrame(frame1)
      window.cancelAnimationFrame(frame2)
    }
  }, [sessionVisible, activeWorktreeId])
}
