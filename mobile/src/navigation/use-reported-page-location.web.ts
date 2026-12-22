import { useEffect, useMemo } from 'react'
import { useGlobalSearchParams, useSegments } from 'expo-router'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { firstParam, readWorkspaceRouteExecutionHost } from './route-param-reader'
import { workspaceRouteHref } from './workspace-execution-host'
import { workspacePeerHref } from './workspace-peer-route'
import { stringifyRouteHref } from './route-href'
import { STANDALONE_SESSION_PARAM } from './host-stack-navigation'
import { useWorkspacePeerRouteSupport } from './use-workspace-peer-route-support.web'

// Tell the shell which session this document shows, so it can treat a notification for it as already seen,
// and the stack that led there, so a document that replaces this one can rebuild it. `trail` is null when it cannot be rebuilt.
// Nothing is reported while `settling`: the shell would take the missing stack as one to forget.
export function useReportedPageLocation(trail: readonly string[] | null, settling: boolean): void {
  const client = usePageBridgeClient()
  const supportsPeerRoutes = useWorkspacePeerRouteSupport()
  const segments = useSegments()
  const params = useGlobalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    executionHost?: string | string[]
    standalone?: string | string[]
    expectedPeerFingerprint?: string | string[]
  }>()
  const host = `/h/${encodeURIComponent(firstParam(params.hostId))}`
  const worktreeId = firstParam(params.worktreeId)
  // Keep standalone so a restored document again opens without the list beneath.
  const standalone = firstParam(params[STANDALONE_SESSION_PARAM]) === '1'
  const href =
    segments.at(-2) === 'session' && worktreeId !== ''
      ? workspaceRouteHref(
          `${host}/session/${encodeURIComponent(worktreeId)}${standalone ? `?${STANDALONE_SESSION_PARAM}=1` : ''}`,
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
  const trailKey = trail === null ? null : trail.join('\n')
  // Keyed on the joined hrefs so a new array with the same entries does not re-notify.
  const stableTrail = useMemo(
    () => (trailKey === null ? undefined : [...(trail ?? [])]),
    [trailKey]
  )
  useEffect(() => {
    if (settling) {
      return
    }
    client.notifyPageLocation(
      !supportsPeerRoutes && firstParam(params.expectedPeerFingerprint) ? host : pinned,
      stableTrail
    )
  }, [
    client,
    pinned,
    supportsPeerRoutes,
    params.expectedPeerFingerprint,
    host,
    stableTrail,
    settling
  ])
}
