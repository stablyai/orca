export const BRIDGE_WORKSPACE_PEER_ROUTES_GRANT = 'workspacePeerRoutes'

function hrefQuery(href: string): URLSearchParams {
  const path = href.split('#')[0]
  const start = path.indexOf('?')
  return new URLSearchParams(start === -1 ? '' : path.slice(start + 1))
}

export function workspacePeerRouteRequired(params: {
  expectedPeerFingerprint?: string | null
  open?: string | null
}): boolean {
  return Boolean(
    params.expectedPeerFingerprint ||
    (params.open && hrefQuery(params.open).get('expectedPeerFingerprint'))
  )
}

export function workspacePeerHrefRequired(href: string): boolean {
  const params = hrefQuery(href)
  return workspacePeerRouteRequired({
    expectedPeerFingerprint: params.get('expectedPeerFingerprint'),
    open: params.get('open')
  })
}
