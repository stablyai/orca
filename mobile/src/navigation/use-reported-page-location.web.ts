import { useEffect } from 'react'
import { useGlobalSearchParams, useSegments } from 'expo-router'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { firstParam, readWorkspaceRouteExecutionHost } from './route-param-reader'
import { workspaceRouteHref } from './workspace-execution-host'
import { workspacePeerHref } from './workspace-peer-route'
import { stringifyRouteHref } from './route-href'
import { STANDALONE_SESSION_PARAM } from './host-stack-navigation'
import { useWorkspacePeerRouteSupport } from './use-workspace-peer-route-support.web'

// Tell the shell which session this document shows, so it can treat a notification for it as already seen,
// and the stack that led there, so a document that replaces this one can rebuild it.
// Nothing is reported while `opening`: the stack to rebuild isn't in yet, and the shell would forget it.
export function useReportedPageLocation(trail: string[] | undefined, opening: boolean): void {
  const client = usePageBridgeClient()
  const supportsPeerRoutes = useWorkspacePeerRouteSupport()
  const segments = useSegments()
  const params = useGlobalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    executionHost?: string | string[]
    standalone?: string | string[]
    homeChat?: string | string[]
    expectedPeerFingerprint?: string | string[]
  }>()
  const host = `/h/${encodeURIComponent(firstParam(params.hostId))}`
  const worktreeId = firstParam(params.worktreeId)
  // Keep standalone so a restored document again opens without the list beneath.
  const standalone = firstParam(params[STANDALONE_SESSION_PARAM]) === '1'
  // Keep an unconfirmed Home Chat too, so a restored document still sends it nothing.
  const homeChat = firstParam(params.homeChat)
  const query = new URLSearchParams({
    ...(standalone ? { [STANDALONE_SESSION_PARAM]: '1' } : {}),
    ...(homeChat ? { homeChat } : {})
  }).toString()
  const href =
    segments.at(-2) === 'session' && worktreeId !== ''
      ? workspaceRouteHref(
          `${host}/session/${encodeURIComponent(worktreeId)}${query && `?${query}`}`,
          readWorkspaceRouteExecutionHost(params.executionHost)
        )
      : host
  const pinned = stringifyRouteHref(
    workspacePeerHref(href, {
      hostId: firstParam(params.hostId),
      executionHost: readWorkspaceRouteExecutionHost(params.executionHost),
      expectedPeerFingerprint: firstParam(params.expectedPeerFingerprint)
    })
  )
  // Joined so an equal stack in a new array doesn't notify again; an href has no whitespace.
  const joinedTrail = trail?.join('\n')
  useEffect(() => {
    if (opening) {
      return
    }
    client.notifyPageLocation(
      !supportsPeerRoutes && firstParam(params.expectedPeerFingerprint) ? host : pinned,
      joinedTrail?.split('\n')
    )
  }, [
    client,
    pinned,
    supportsPeerRoutes,
    params.expectedPeerFingerprint,
    host,
    joinedTrail,
    opening
  ])
}
