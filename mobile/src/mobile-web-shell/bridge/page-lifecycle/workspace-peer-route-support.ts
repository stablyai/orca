export const BRIDGE_WORKSPACE_PEER_ROUTES_GRANT = 'workspacePeerRoutes'

function hrefQuery(href: string): URLSearchParams {
  const path = href.split('#')[0]
  const start = path.indexOf('?')
  return new URLSearchParams(start === -1 ? '' : path.slice(start + 1))
}

// Stack matching reads the first value while setParams applies the last.
function acceptsPeer(params: URLSearchParams, supported: boolean): boolean {
  const peers = params.getAll('expectedPeerFingerprint')
  return (
    !peers.some(Boolean) ||
    (supported && peers.length === 1 && params.getAll('executionHost').length <= 1)
  )
}

export function acceptsWorkspacePeerRoute(
  params: { expectedPeerFingerprint?: string | null; open?: string | null },
  supported: boolean
): boolean {
  return (
    (!params.expectedPeerFingerprint || supported) &&
    (!params.open || acceptsPeer(hrefQuery(params.open), supported))
  )
}

export function acceptsWorkspacePeerHref(href: string, supported: boolean): boolean {
  const params = hrefQuery(href)
  const opens = params.getAll('open')
  return (
    acceptsPeer(params, supported) &&
    opens.every((open) => acceptsPeer(hrefQuery(open), supported && opens.length === 1))
  )
}
