import { isMemberRefusalSentence } from '@/runtime/rpc/calls/bot-member-refusal'
import { returnToLinkSourceOnClose } from '../navigation/browser-link-source-return'
import { createBrowserLinkHostMatcher } from '../navigation/browser-link-owner'
import {
  isExpectedRuntimeBrowserRoute,
  isSshDeploymentClientBrowserRoute,
  isExpectedSshBrowserRoute
} from './workspace-browser-route-eligibility'
import {
  workspaceBrowserLinkDestination,
  openClientWorkspaceBrowserLink,
  prepareRuntimeBrowserLink,
  materializedBrowserLinkOutcome,
  resolveRuntimeBrowserLinkProfileId
} from './workspace-browser-link-open'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/browser/creation/web-runtime-browser-creation'
import type { WebRuntimeBrowserCreationFailureInfo } from '@/runtime/browser/creation/web-runtime-browser-creation-context'
import { resolveWebRuntimeBrowserClientTargetGroup } from '@/runtime/browser/creation/web-runtime-browser-client-target-group'
import { useAppStore } from '@/store/index'
import { resolveNewBrowserTabProfile } from '@/store/slices/browser/profiles/browser-new-tab-profile'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getClientCreationActionPolicy } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import type { ClientCreationActionAvailability } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import { resolveWorktreeOperationRoute } from '../../workspace/ownership/worktree-operation-route'
import { getFixedWorkspaceOperationRoute } from '../../workspace/ownership/fixed-workspace-operation-route'
import {
  clientCreateFailure,
  hostUnavailableFailure,
  intentPresentation,
  NOT_WEB_LINK,
  openFailure,
  remoteOpenFailure,
  routeFailure,
  validateTarget,
  WorkspaceBrowserOpenError
} from './workspace-browser-tab-presentation'
import type {
  BrowserLinkOpenContext,
  BrowserOpenOutcome
} from '../navigation/browser-link-destination'
import type { AppState } from '@/store/types'
import type { SearchEngine } from '../../../../../shared/browser/navigation/browser-url'
import type { BrowserClientHostPlacementPreference } from '../../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'

export type WorkspaceBrowserTabIntent = { kind: 'url' } | { kind: 'search'; engine: SearchEngine }

export type OpenWorkspaceBrowserTabRequest = {
  workspaceId: string
  linkContext?: BrowserLinkOpenContext
  onLinkOutcome?: (outcome: BrowserOpenOutcome) => void
  targetGroupId?: string
  /** Opens the tab in a new split beside this group instead of targetGroupId. */
  split?: TabSplitTarget
  /** Client-local unified tab id of the source; a source-following open omits targetGroupId. */
  afterTabId?: string
  url: string
  intent: WorkspaceBrowserTabIntent
  /** Keep the caller's current terminal/task surface selected while creating the tab. */
  focusOnCreate?: boolean
  /** Keep the caller's current workspace selected while creating the tab. */
  selectWorktree?: boolean
  expectedRuntimeEnvironmentId?: string
  expectedSshConnectionId?: string
  /** Keep an existing desktop provider, only after matching the asserted source owner. */
  allowClientBrowserFallback?: boolean
  /** Let an SSH-owned link open a desktop tab when its host browses from this device. */
  allowSshDeviceBrowser?: boolean
  /** Open a desktop-owned page inside a runtime workspace. */
  browseFromThisDevice?: boolean
  /** Override placement for links whose pane explicitly requires server ownership. */
  placementPreference?: BrowserClientHostPlacementPreference
}

async function createClientBrowserTab(
  state: AppState,
  request: OpenWorkspaceBrowserTabRequest,
  hostId: ExecutionHostId,
  presentation: { error: string; title: string },
  // Desktop-rendered pages in runtime workspaces keep runtime ownership or palette/activation disowns their tabs.
  ownerHostId: ExecutionHostId = hostId
): Promise<string | null> {
  if (request.linkContext) {
    const destination = {
      ...workspaceBrowserLinkDestination(request, ownerHostId, null, hostId),
      reuseWebsite: request.linkContext.reuseWebsite
    }
    const outcome = await openClientWorkspaceBrowserLink(request, destination, presentation.title)
    request.onLinkOutcome?.(outcome)
    return outcome.status === 'opened' ? outcome.result.browserPageId : null
  }
  try {
    const created = state.createBrowserTab(request.workspaceId, request.url, {
      activate: request.focusOnCreate !== false,
      browserRuntimeEnvironmentId: null,
      focusAddressBar: false,
      executionHostId: ownerHostId,
      ...resolveNewBrowserTabProfile(state, request.workspaceId, hostId),
      targetGroupId: request.targetGroupId,
      ...(request.split ? { split: request.split } : {}),
      ...(request.afterTabId ? { afterTabId: request.afterTabId } : {}),
      title: presentation.title
    })
    return created.activePageId ?? null
  } catch (error) {
    throw clientCreateFailure(presentation.error, error)
  }
}

function assertManagedBrowserEnabled(
  availability: ClientCreationActionAvailability,
  presentation: { error: string }
): asserts availability is Extract<ClientCreationActionAvailability, { state: 'enabled' }> {
  if (availability.state !== 'enabled') {
    const { reason } = availability
    const error = isMemberRefusalSentence(reason) ? reason : presentation.error
    throw routeFailure(error, reason, 'browser_unavailable')
  }
}

/** Resolves to the page id when the page renders on this desktop, else null. */
export async function openWorkspaceBrowserTab(
  request: OpenWorkspaceBrowserTabRequest
): Promise<string | null> {
  if (request.linkContext?.isCurrentRequest?.() === false) {
    request.onLinkOutcome?.({ status: 'superseded' })
    return null
  }
  const presentation = intentPresentation(request.intent, request.url)
  if (!validateTarget(request.url)) {
    throw openFailure(presentation.error, 'target is not an http(s) URL', undefined, NOT_WEB_LINK)
  }
  const state = useAppStore.getState()
  const availability = getClientCreationActionPolicy(state, request.workspaceId)['managed-browser']
  assertManagedBrowserEnabled(availability, presentation)
  const route =
    getFixedWorkspaceOperationRoute(request.workspaceId, state) ??
    resolveWorktreeOperationRoute(state, request.workspaceId)
  if (!route) {
    throw hostUnavailableFailure(presentation.error, 'no active worktree route')
  }
  const capturedHost = request.linkContext?.linkIntent?.hostId
  if (
    capturedHost &&
    (!route.executionHostId ||
      !createBrowserLinkHostMatcher(
        state,
        request.workspaceId,
        route.executionHostId
      )(capturedHost))
  ) {
    request.onLinkOutcome?.({ status: 'refused' })
    return null
  }
  const environmentId = route.runtimeEnvironmentId?.trim() || null
  const expectedEnvironmentId = request.expectedRuntimeEnvironmentId?.trim() ?? null
  const expectedSshConnectionId = request.expectedSshConnectionId?.trim() ?? null
  if (expectedEnvironmentId !== null && expectedSshConnectionId !== null) {
    throw routeFailure(
      presentation.error,
      'browser owner assertion is ambiguous',
      'owner_ambiguous'
    )
  }
  const runtimeOwnerRoute =
    expectedEnvironmentId !== null &&
    isExpectedRuntimeBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedEnvironmentId,
      request.allowClientBrowserFallback
    )
  const sshDeploymentClientRoute =
    expectedEnvironmentId !== null &&
    !runtimeOwnerRoute &&
    isSshDeploymentClientBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedEnvironmentId,
      request.allowSshDeviceBrowser
    )
  if (expectedEnvironmentId !== null && !runtimeOwnerRoute && !sshDeploymentClientRoute) {
    throw routeFailure(
      presentation.error,
      'asserted runtime cannot provide this managed browser',
      'browser_unavailable'
    )
  }
  if (
    expectedSshConnectionId !== null &&
    !isExpectedSshBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedSshConnectionId,
      request.allowClientBrowserFallback || request.allowSshDeviceBrowser
    )
  ) {
    throw routeFailure(
      presentation.error,
      'asserted SSH connection cannot provide this browser',
      'ssh_browser_unavailable'
    )
  }
  const host = parseExecutionHostId(route.executionHostId)
  if (!environmentId) {
    if (!host || host.kind === 'runtime') {
      throw hostUnavailableFailure(presentation.error, 'workspace host is unresolved')
    }
    return createClientBrowserTab(state, request, host.id, presentation)
  }
  if (
    route.executionHostId &&
    (!host || (host.kind === 'runtime' && host.environmentId !== environmentId))
  ) {
    throw hostUnavailableFailure(presentation.error, 'workspace host does not own its runtime')
  }
  // Preserve desktop-provider behavior only for opted-in sources and SSH-deployed servers.
  if (
    (request.browseFromThisDevice && expectedEnvironmentId === null && host?.kind === 'runtime') ||
    ((expectedEnvironmentId === null ||
      sshDeploymentClientRoute ||
      (request.allowClientBrowserFallback && runtimeOwnerRoute)) &&
      availability.provider === 'local-client')
  ) {
    const localHostId = host && host.kind !== 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
    const ownerHostId =
      host?.kind === 'runtime' && route.executionHostId ? route.executionHostId : localHostId
    return createClientBrowserTab(state, request, localHostId, presentation, ownerHostId)
  }
  const hostId = route.executionHostId
  const destination =
    request.linkContext && hostId
      ? workspaceBrowserLinkDestination(request, hostId, environmentId, hostId)
      : null
  const profileId = resolveRuntimeBrowserLinkProfileId(state, request.workspaceId, destination)
  const placement = destination
    ? prepareRuntimeBrowserLink(request, {
        ...destination,
        // When tabCreate leaves the profile to the host, its current default may differ from our cache.
        reuseWebsite: profileId != null && request.linkContext?.reuseWebsite
      })
    : { status: 'create' as const, groupId: request.targetGroupId }
  if (placement.status !== 'create') {
    request.onLinkOutcome?.(placement)
    return placement.status === 'opened' ? placement.result.browserPageId : null
  }
  const targetGroupId = placement.groupId
  let created = false
  let failure: WebRuntimeBrowserCreationFailureInfo | null = null
  try {
    created = await createWebRuntimeSessionBrowserTab({
      worktreeId: request.workspaceId,
      environmentId,
      url: request.url,
      ...resolveWebRuntimeBrowserClientTargetGroup(
        state,
        { ...request, targetGroupId, ...(destination ? { split: placement.split } : {}) },
        environmentId
      ),
      profileId,
      ...(request.linkContext ? { isCurrentRequest: request.linkContext.isCurrentRequest } : {}),
      initialNavigationSignal: request.linkContext?.initialNavigationSignal,
      ...(destination
        ? {
            onMaterialized: (pageId: string) =>
              request.onLinkOutcome?.(materializedBrowserLinkOutcome(request, destination, pageId))
          }
        : {}),
      ...(request.afterTabId ? { clientAfterTabId: request.afterTabId } : {}),
      // Owner-pinned links need the host tab published before client reconciliation.
      ...(expectedEnvironmentId !== null ? { waitForRegistration: true } : {}),
      placementPreference: request.placementPreference,
      // Tab-bar opens must surface their workspace or background creates appear to do nothing.
      ...(request.focusOnCreate !== undefined ? { focusOnCreate: request.focusOnCreate } : {}),
      selectWorktree: request.selectWorktree !== false,
      stagedTitle: presentation.title,
      stagedFocusAddressBar: false,
      failureLogMode: 'operation-only',
      onFailure: (info) => (failure = info)
    })
  } catch (error) {
    throw remoteOpenFailure(presentation.error, failure, error)
  }
  if (!created) {
    throw remoteOpenFailure(presentation.error, failure, null)
  }
  return null
}

/** Detailed link results are additive to the generic page-id contract. */
export async function openWorkspaceBrowserTabForLink(
  request: OpenWorkspaceBrowserTabRequest & { linkContext: BrowserLinkOpenContext }
): Promise<BrowserOpenOutcome> {
  let outcome: BrowserOpenOutcome = { status: 'failed' }
  try {
    await openWorkspaceBrowserTab({
      ...request,
      onLinkOutcome: (result) => {
        outcome = result
        const sourceTabId = request.linkContext.linkIntent?.sourceTabId
        if (result.status === 'opened' && sourceTabId) {
          returnToLinkSourceOnClose(result.result, sourceTabId)
        }
      }
    })
  } catch (error) {
    if (request.linkContext.isCurrentRequest?.() === false) {
      return { status: 'superseded' }
    }
    // A failure that knows its reason keeps it, so the toast can name it.
    if (error instanceof WorkspaceBrowserOpenError) {
      throw error
    }
    return { status: 'failed' }
  }
  return outcome
}
