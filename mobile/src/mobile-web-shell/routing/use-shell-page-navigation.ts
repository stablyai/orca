import { useNavigation, useNavigationContainerRef, useRouter } from 'expo-router'
import { isStandaloneSessionHref } from '../../navigation/host-stack-navigation'
import { nativeSessionReturn, nativeStackReturn } from './native-stack-return'
import { isHostRouteOf } from './page-route-policy'

// Push so Back reveals the mounted page without downloading or handshaking again, unless the page replaced itself.
export function useShellPageNavigation(hostId: string, overlay: boolean) {
  const router = useRouter()
  const navigation = useNavigation()
  const navigationContainer = useNavigationContainerRef()

  const openPageRoute = (href: string, replace = false): void => {
    if (overlay) {
      return void router.replace(href)
    }
    // Return to an existing screen rather than pushing a duplicate over the live one.
    const rootState = navigationContainer.getRootState()
    // A pane request goes to the session's existing entry, whose spent paneKey no longer equals the href's.
    const session = rootState ? nativeSessionReturn(rootState, href) : null
    if (session) {
      const { target, source, count, routeKey, params } = session
      if (count > 0) {
        navigation.dispatch({ type: 'POP', payload: { count }, target, source })
      }
      navigation.dispatch({
        type: 'SET_PARAMS',
        target,
        source: routeKey,
        payload: { params }
      })
      return
    }
    const onStack = rootState ? nativeStackReturn(rootState, href) : null
    if (onStack === 'current') {
      return
    }
    if (onStack) {
      navigation.dispatch({
        type: 'POP',
        payload: { count: onStack.count },
        target: onStack.target,
        source: onStack.source
      })
      return
    }
    // Host exits preserve notice params and replace cold deep links at either width.
    if (isHostRouteOf(href, hostId)) {
      router.dismissTo(href)
      return
    }
    // A standalone session takes the host list's place, so Back leaves the host.
    return void (replace || isStandaloneSessionHref(href)
      ? router.replace(href)
      : router.push(href))
  }

  return { router, navigation, openPageRoute }
}
