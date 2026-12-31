import { useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useNavigation, useNavigationContainerRef, useRouter } from 'expo-router'
import { Platform } from 'react-native'
import {
  coordinateHostStackNavigation,
  type HostStackRootNavigation,
  type HostStackRouteTarget,
  type PendingHostStackNavigation
} from './host-stack-navigation'
import { WorkspacePeerContext } from './workspace-peer-route'
import { useWorkspacePeerRouteSupport } from './use-workspace-peer-route-support'
import { acceptsWorkspacePeerRoute } from '../mobile-web-shell/bridge/page-lifecycle/workspace-peer-route-support'
import { workspaceExecutionHostsMatch } from './route-param-reader'
import { openOnAppStack } from './open-on-app-stack'

// One root navigator needs one pending transition so Resume and Tasks pushes can cancel each other.
let pendingNavigation: PendingHostStackNavigation | null = null

// Jump back in and notification taps open a session inside its host's document instead of a second one.
export function useOpenHostStackRoute(
  openInHostDocument = false,
  keepPlacement = false
): (hostId: string, target: HostStackRouteTarget) => void {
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
  // Unmount may cancel only its own transition, never another screen’s notification push.
  const armedRef = useRef<PendingHostStackNavigation | null>(null)

  useEffect(
    () => () => {
      if (armedRef.current && armedRef.current === pendingNavigation) {
        pendingNavigation.controller.cancel()
        pendingNavigation = null
      }
      armedRef.current = null
    },
    []
  )

  return useCallback(
    (hostId, target) => {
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
      if (openOnAppStack(hostId, destination, openInHostDocument)) {
        return
      }
      pendingNavigation = coordinateHostStackNavigation(
        pendingNavigation,
        navigation,
        router,
        hostId,
        destination,
        // A page is already that document: it pushes the session on its own stack.
        openInHostDocument && Platform.OS !== 'web',
        keepPlacement
      )
      armedRef.current = pendingNavigation
    },
    [keepPlacement, navigation, openInHostDocument, router, peer, supportsPeerRoutes]
  )
}
