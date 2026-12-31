import { useCallback, useContext, useMemo } from 'react'
import { useNavigation, useRouter } from 'expo-router'

import { leaveHostRoute } from '../host-route-exit'
import { repeatsLastPush } from './repeated-push'
import { stringifyRouteHref } from './route-href'
import { WorkspacePeerContext, workspacePeerHref } from './workspace-peer-route'

export type RouteHandoff = ReturnType<typeof useRouter>

// Native routes use Expo directly; the web sibling hands targets outside the page back to the shell.
export function useRouteHandoff(): RouteHandoff {
  const router = useRouter()
  const peer = useContext(WorkspacePeerContext)
  return useMemo<RouteHandoff>(() => {
    const push: RouteHandoff['push'] = (href, options) => {
      if (!repeatsLastPush(stringifyRouteHref(href))) {
        router.push(workspacePeerHref(href, peer), options)
      }
    }
    return peer?.expectedPeerFingerprint
      ? {
          ...router,
          push,
          navigate: (href, options) => router.navigate(workspacePeerHref(href, peer), options),
          replace: (href, options) => router.replace(workspacePeerHref(href, peer), options),
          dismissTo: (href, options) => router.dismissTo(workspacePeerHref(href, peer), options),
          prefetch: (href) => router.prefetch(workspacePeerHref(href, peer))
        }
      : { ...router, push }
  }, [router, peer])
}

// Null without a shell. `returns` says whether the shell goes back to a session's existing entry instead of pushing a second one.
export type ShellSessionHandoff = Readonly<{
  returns: () => boolean
  open: (href: string) => void
}> | null

export function useShellSessionHandoff(): ShellSessionHandoff {
  return null
}

/** Back out of a host's list, to whatever opened the host. */
export function useLeaveHostList(_embedded: boolean): () => void {
  const router = useRouter()
  // The sidebar sits outside the host's stack, so this pops the whole host.
  const navigation = useNavigation()
  return useCallback(() => {
    if (navigation.canGoBack()) {
      navigation.goBack()
    } else {
      leaveHostRoute(router)
    }
  }, [navigation, router])
}

/** Back past this screen and the one beneath it. */
export function useBackPastBeneath(): () => void {
  const router = useRouter()
  const navigation = useNavigation()
  return useCallback(() => {
    if ((navigation.getState()?.index ?? 0) >= 2) {
      router.dismiss(2)
    } else {
      router.back()
    }
  }, [navigation, router])
}
