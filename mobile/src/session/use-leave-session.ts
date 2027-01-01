import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { useLeaveHostList, type RouteHandoff } from '../navigation/route-handoff'
import { RouteBesideHostListContext } from '../navigation/route-shown'

// Longer than a screen takes to close, so only a Back the app ignored gets this far.
const IGNORED_BACK_MS = 1000

/** Back out of a session, or to its host's list when the app ignores Back with nothing beneath the page. */
export function useLeaveSession(route: { hostId: string; router: RouteHandoff }): () => void {
  const besideHostList = useContext(RouteBesideHostListContext)
  const leaveHost = useLeaveHostList(true)
  // Read when a save finishes, which can be after a rotation.
  const latestRef = useRef({ route, leaveHost: besideHostList ? leaveHost : null })
  useLayoutEffect(() => {
    latestRef.current = { route, leaveHost: besideHostList ? leaveHost : null }
  })
  const ignoredBack = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(ignoredBack.current), [])
  return useCallback(() => {
    // Going back would only empty this side: the list is on screen already.
    if (latestRef.current.leaveHost) {
      latestRef.current.leaveHost()
      return
    }
    const { router: leaving } = latestRef.current.route
    const alone = !leaving.canGoBack()
    leaving.back()
    if (!alone) {
      return
    }
    // The page's Back hands the exit to the app, and older apps ignore it when nothing is beneath the page.
    clearTimeout(ignoredBack.current)
    ignoredBack.current = setTimeout(() => {
      const { hostId, router } = latestRef.current.route
      if (!router.canGoBack()) {
        router.replace(`/h/${encodeURIComponent(hostId)}`)
      }
    }, IGNORED_BACK_MS)
  }, [])
}
