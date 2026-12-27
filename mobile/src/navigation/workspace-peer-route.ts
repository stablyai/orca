import { createContext } from 'react'
import { stringifyRouteHref, type RouterHref } from './route-href'
import { workspaceExecutionHostsMatch } from './route-param-reader'

export type WorkspacePeer = {
  hostId: string
  executionHost?: string
  expectedPeerFingerprint?: string
}
export const WorkspacePeerContext = createContext<WorkspacePeer | undefined>(undefined)

export function workspacePeerHref(href: RouterHref, peer: WorkspacePeer | undefined): RouterHref {
  if (!peer?.expectedPeerFingerprint || !peer.executionHost) {
    return href
  }
  const target = stringifyRouteHref(href)
  if (!target.startsWith(`/h/${encodeURIComponent(peer.hostId)}/`)) {
    return href
  }
  const url = new URL(target, 'https://orca.invalid')
  if (
    !workspaceExecutionHostsMatch(
      url.searchParams.get('executionHost') ?? undefined,
      peer.executionHost
    ) ||
    url.searchParams.get('expectedPeerFingerprint')
  ) {
    return href
  }
  url.searchParams.set('expectedPeerFingerprint', peer.expectedPeerFingerprint)
  return `${url.pathname}${url.search}${url.hash}`
}
