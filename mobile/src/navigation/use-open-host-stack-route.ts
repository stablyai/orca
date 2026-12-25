import { useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useNavigation, useNavigationContainerRef, useRouter } from 'expo-router'
import type {
  HostStackOpenCurrent,
  HostStackRootNavigation,
  HostStackRouteTarget
} from './host-stack-navigation'
import {
  coordinateHostStackNavigation,
  type PendingHostStackNavigation
} from './pending-host-stack-navigation'
import { WorkspacePeerContext } from './workspace-peer-route'
import { useWorkspacePeerRouteSupport } from './use-workspace-peer-route-support'
import { acceptsWorkspacePeerRoute } from '../mobile-web-shell/bridge/page-lifecycle/workspace-peer-route-support'
import { workspaceExecutionHostsMatch } from './route-param-reader'

// One root navigator needs one pending transition so Resume and Tasks pushes can cancel each other.
let pendingNavigation: PendingHostStackNavigation | null = null
// The screen whose tap set the pending transition's latest target.
let pendingSender: object | null = null

// Jump back in and notification taps open a session inside its host's document instead of a second one.
export function useOpenHostStackRoute(
  openInHostDocument = false
): (hostId: string, target: HostStackRouteTarget, current?: HostStackOpenCurrent) => void {
  const screenNavigation = useNavigation<HostStackRootNavigation>()
  const container = useNavigationContainerRef()
  // Read the whole tree: a navigator's own state omits a freshly mounted host stack until that stack next changes.
  const navigation = useMemo<HostStackRootNavigation>(
    () => ({
      addListener: (event, listener) => screenNavigation.addListener(event, listener),
      dispatch: (action) => screenNavigation.dispatch(action),
      getState: () => (container.isReady() ? container.getRootState() : undefined)
    }),
    [container, screenNavigation]
  )
  const router = useRouter()
  const peer = useContext(WorkspacePeerContext)
  const supportsPeerRoutes = useWorkspacePeerRouteSupport()
  // Unmount may cancel only its own transition while its tap is still the latest target, never another screen’s push.
  const armedRef = useRef<PendingHostStackNavigation | null>(null)

  useEffect(
    () => () => {
      if (
        armedRef.current &&
        armedRef.current === pendingNavigation &&
        pendingSender === armedRef
      ) {
        pendingNavigation.controller.cancel()
        pendingNavigation = null
        pendingSender = null
      }
      armedRef.current = null
    },
    []
  )

  return useCallback(
    (hostId, target, current) => {
      const destination =
        peer?.expectedPeerFingerprint &&
        peer.hostId === hostId &&
        workspaceExecutionHostsMatch(peer.executionHost, target.params.executionHost) &&
        !target.params.expectedPeerFingerprint
          ? {
              ...target,
              params: { ...target.params, expectedPeerFingerprint: peer.expectedPeerFingerprint }
            }
          : target
      if (!acceptsWorkspacePeerRoute(destination.params, supportsPeerRoutes)) {
        console.warn('[page-bridge] workspace peer routes need a newer mobile app')
        return
      }
      const previous = pendingNavigation
      pendingNavigation = coordinateHostStackNavigation(
        previous,
        navigation,
        router,
        hostId,
        destination,
        openInHostDocument,
        current
      )
      // A retarget joins another screen's open; only an open this call started is its own to cancel.
      if (pendingNavigation !== previous) {
        armedRef.current = pendingNavigation
      }
      pendingSender = armedRef
    },
    [navigation, openInHostDocument, router, peer, supportsPeerRoutes]
  )
}
