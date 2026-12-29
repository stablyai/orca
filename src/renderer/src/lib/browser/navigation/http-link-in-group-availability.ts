import { resolveBrowserLinkSession } from './browser-link-session'
import { createBrowserLinkHostMatcher } from './browser-link-owner'
import { captureLinkOpenIntent } from '../../links/placement/link-open-intent'
import { getWorkspaceClientCreationActionPolicy } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import { resolveWorktreeOperationRoute } from '../../workspace/ownership/worktree-operation-route'
import { getFixedWorkspaceOperationRoute } from '../../workspace/ownership/fixed-workspace-operation-route'
import {
  isExpectedRuntimeBrowserRoute,
  isSshDeploymentClientBrowserRoute,
  isExpectedSshBrowserRoute
} from '../workspace/workspace-browser-route-eligibility'
import { selectBrowserLinkDestination } from './browser-link-destination'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { HttpLinkGroupActionRequest } from './http-link-routing'

/** Strict local creation is supported; an unproven runtime route can only reuse a pinned match. */
export function canOfferHttpLinkGroupAction(
  state: AppState,
  request: HttpLinkGroupActionRequest
): boolean {
  const availability = getWorkspaceClientCreationActionPolicy(state, request.workspaceId)[
    'managed-browser'
  ]
  const route =
    getFixedWorkspaceOperationRoute(request.workspaceId, state) ??
    resolveWorktreeOperationRoute(state, request.workspaceId)
  const intent = captureLinkOpenIntent(state, request.workspaceId, request.sourceTabId, {
    explicitSourceGroup: true
  })
  if (
    !intent?.targetGroupId ||
    !route?.executionHostId ||
    !createBrowserLinkHostMatcher(
      state,
      request.workspaceId,
      route.executionHostId
    )(intent.hostId) ||
    availability.state !== 'enabled'
  ) {
    return false
  }
  const owner = request.sourceOwner
  if (owner?.kind === 'unknown') {
    return false
  }
  // Match openHttpLink: links that open in Orca may use a "This device" SSH host's desktop tab.
  const allowSshDeviceBrowser = state.settings?.openLinksInApp === true
  if (owner?.kind === 'ssh') {
    return isExpectedSshBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      owner.connectionId,
      allowSshDeviceBrowser
    )
  }
  if (owner?.kind !== 'runtime') {
    return parseExecutionHostId(route.executionHostId)?.kind !== 'runtime'
  }
  if (
    isSshDeploymentClientBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      owner.runtimeEnvironmentId,
      allowSshDeviceBrowser
    )
  ) {
    return true
  }
  if (
    !request.url ||
    !isExpectedRuntimeBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      owner.runtimeEnvironmentId
    )
  ) {
    return false
  }
  const profileHostId = toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
  const selection = selectBrowserLinkDestination(
    state,
    {
      worktreeId: request.workspaceId,
      executionHostId: route.executionHostId,
      browserRuntimeEnvironmentId: owner.runtimeEnvironmentId,
      profileHostId,
      ...resolveBrowserLinkSession(state, request.workspaceId, profileHostId),
      resource: { kind: 'website', url: request.url }
    },
    intent
  )
  return selection.status === 'ready' && selection.match !== null
}
