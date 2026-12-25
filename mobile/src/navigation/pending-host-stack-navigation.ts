import {
  navigateToHostStackRoute,
  type HostStackNavigationController,
  type HostStackOpenCurrent,
  type HostStackRootNavigation,
  type HostStackRouter,
  type HostStackRouteTarget
} from './host-stack-navigation'

export type PendingHostStackNavigation = Readonly<{
  hostId: string
  controller: HostStackNavigationController
}>

// A tap for the host still opening retargets that open; one for another host replaces it.
export function coordinateHostStackNavigation(
  current: PendingHostStackNavigation | null,
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  target: HostStackRouteTarget,
  openInHostDocument = false,
  isCurrent?: HostStackOpenCurrent
): PendingHostStackNavigation {
  if (current?.hostId === hostId && current.controller.isActive()) {
    current.controller.retarget(target, openInHostDocument, isCurrent)
    return current
  }
  current?.controller.cancel()
  return {
    hostId,
    controller: navigateToHostStackRoute(
      navigation,
      router,
      hostId,
      target,
      openInHostDocument,
      isCurrent
    )
  }
}
