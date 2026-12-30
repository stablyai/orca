import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { RouteHandoff } from '../navigation/route-handoff'

// Longer than a screen takes to close, so only a Back the app ignored gets this far.
const IGNORED_BACK_MS = 1000

/** Back out of a session, or to its host's list when the app ignores Back with nothing beneath the page. */
export function useLeaveSession(route: { hostId: string; router: RouteHandoff }): () => void {
  const routeRef = useRef(route)
  useLayoutEffect(() => {
    routeRef.current = route
  })
  const ignoredBack = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(ignoredBack.current), [])
  return useCallback(() => {
    const { router: leaving } = routeRef.current
    const alone = !leaving.canGoBack()
    leaving.back()
    if (!alone) {
      return
    }
    // The page's Back hands the exit to the app, and older apps ignore it when nothing is beneath the page.
    clearTimeout(ignoredBack.current)
    ignoredBack.current = setTimeout(() => {
      const { hostId, router } = routeRef.current
      if (!router.canGoBack()) {
        router.replace(`/h/${encodeURIComponent(hostId)}`)
      }
    }, IGNORED_BACK_MS)
  }, [])
}
