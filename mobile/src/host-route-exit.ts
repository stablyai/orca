/** Back to the previous screen, or Home when a link or pairing left nothing beneath. */
export function backOrHome(router: {
  canGoBack: () => boolean
  back: () => void
  replace: (href: '/') => void
}): void {
  if (router.canGoBack()) {
    router.back()
  } else {
    router.replace('/')
  }
}

type HostRouteExitRouter = {
  dismissTo: (href: '/') => void
}

export function leaveHostRoute(router: HostRouteExitRouter): void {
  // Direct pairing may make the host route the root; dismissTo pops home when present or replaces after a cold entry, avoiding split-view detail history.
  router.dismissTo('/')
}
