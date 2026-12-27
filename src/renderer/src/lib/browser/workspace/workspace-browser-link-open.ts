import { focusOpenedBrowserLink } from '../navigation/browser-link-focus'
import { createBrowserLinkHostMatcher } from '../navigation/browser-link-owner'
import { resolveBrowserLinkSession } from '../navigation/browser-link-session'
import { useAppStore } from '@/store/index'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { getRepoBrowserProfileId } from '@/store/slices/browser/profiles/browser-new-tab-profile'
import { hasSyncedDefaultBrowserProfile } from '@/store/slices/browser/hosts/browser-host-state'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { openLocalBrowserLink, browserLinkCommitIsValid } from '../navigation/browser-link-open'
import {
  selectBrowserLinkDestination,
  browserOpenResultForPage,
  currentBrowserLinkMatch
} from '../navigation/browser-link-destination'
import type {
  BrowserLinkDestination,
  BrowserOpenOutcome
} from '../navigation/browser-link-destination'
import { activateBrowserWorkspaceTab } from './browser-workspace-tab-activation'
import { resolveWorktreeOperationRoute } from '../../workspace/ownership/worktree-operation-route'
import { getFixedWorkspaceOperationRoute } from '../../workspace/ownership/fixed-workspace-operation-route'
import {
  getWorkspaceClientCreationActionPolicy,
  runtimeHostsPagesOnThisDesktop
} from '../../workspace/creation/surface-policy/client-creation-action-policy'
import { selectWorkspaceSurface } from '../../workspace/activation/workspace-surface-reveal'
import { showWorkspaceTabs } from '../navigation/http-link-browser-placement'
import type { AppState } from '@/store/types'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { OpenWorkspaceBrowserTabRequest } from './workspace-browser-tab-open'

function ownsBrowserRoute(
  state: AppState,
  request: OpenWorkspaceBrowserTabRequest,
  destination: BrowserLinkDestination
): boolean {
  const route =
    getFixedWorkspaceOperationRoute(request.workspaceId, state) ??
    resolveWorktreeOperationRoute(state, request.workspaceId)
  if (!route?.executionHostId) {
    return false
  }
  return (
    createBrowserLinkHostMatcher(
      state,
      request.workspaceId,
      destination.executionHostId
    )(route.executionHostId) &&
    (!destination.browserRuntimeEnvironmentId ||
      route.runtimeEnvironmentId === destination.browserRuntimeEnvironmentId) &&
    getWorkspaceClientCreationActionPolicy(state, request.workspaceId)['managed-browser'].state ===
      'enabled'
  )
}

export function workspaceBrowserLinkDestination(
  request: OpenWorkspaceBrowserTabRequest,
  executionHostId: ExecutionHostId,
  runtimeId: string | null,
  profileHostId: ExecutionHostId
): BrowserLinkDestination {
  const state = useAppStore.getState()
  const sessionHostId = runtimeId ? toRuntimeExecutionHostId(runtimeId) : profileHostId
  const session = resolveBrowserLinkSession(state, request.workspaceId, sessionHostId)
  // Desktop-hosted links on orcad (no client profile-switch capability) land in Default.
  const statuses = runtimeId ? readRuntimeStatuses() : undefined
  const caps = runtimeId ? runtimeHostStatusEntry(statuses!, runtimeId)?.status?.capabilities : null
  const defaultOnly =
    Boolean(
      runtimeId && caps && !caps.includes(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY)
    ) &&
    getRepoBrowserProfileId(state, request.workspaceId, sessionHostId) === undefined &&
    runtimeHostsPagesOnThisDesktop(state, runtimeId!, statuses, request.placementPreference)
  return {
    worktreeId: request.workspaceId,
    executionHostId,
    browserRuntimeEnvironmentId: runtimeId,
    profileHostId: sessionHostId,
    sessionProfileId: defaultOnly ? null : session.sessionProfileId,
    sessionPartition: defaultOnly ? null : session.sessionPartition,
    resource: { kind: 'website', url: request.url }
  }
}

export function resolveRuntimeBrowserLinkProfileId(
  state: AppState,
  worktreeId: string,
  destination: Pick<BrowserLinkDestination, 'profileHostId' | 'sessionProfileId'> | null
): string | null | undefined {
  if (!destination) {
    return undefined
  }
  const repoId = getRepoBrowserProfileId(state, worktreeId, destination.profileHostId)
  if (repoId !== undefined) {
    return repoId ?? 'default'
  }
  return hasSyncedDefaultBrowserProfile(destination.profileHostId)
    ? undefined
    : destination.sessionProfileId
}

export async function openClientWorkspaceBrowserLink(
  request: OpenWorkspaceBrowserTabRequest,
  destination: BrowserLinkDestination,
  title: string
): Promise<BrowserOpenOutcome> {
  if (!request.linkContext) {
    return { status: 'failed' }
  }
  return openLocalBrowserLink({
    destination,
    context: request.linkContext,
    url: request.url,
    options: { title, activate: request.focusOnCreate !== false },
    ownsRoute: (state) => ownsBrowserRoute(state, request, destination),
    reveal: () => {
      const state = useAppStore.getState()
      selectWorkspaceSurface(state, request.workspaceId)
      showWorkspaceTabs(state, request.workspaceId)
    }
  })
}

export function prepareRuntimeBrowserLink(
  request: OpenWorkspaceBrowserTabRequest,
  destination: BrowserLinkDestination
): { status: 'create'; groupId?: string; split?: TabSplitTarget } | BrowserOpenOutcome {
  const context = request.linkContext
  if (!context) {
    return { status: 'create', groupId: request.targetGroupId }
  }
  if (context.isCurrentRequest?.() === false) {
    return { status: 'superseded' }
  }
  const state = useAppStore.getState()
  const selection = selectBrowserLinkDestination(state, destination, context.linkIntent)
  if (selection.status === 'refused') {
    return selection
  }
  if (
    !browserLinkCommitIsValid(
      state,
      destination,
      context,
      selection.groupId ?? selection.split?.sourceGroupId,
      (current) => ownsBrowserRoute(current, request, destination)
    )
  ) {
    return { status: 'refused' }
  }
  if (selection.match) {
    const result = selection.match
    if (request.focusOnCreate === false || context.canReveal?.() === false) {
      return { status: 'opened', result }
    }
    selectWorkspaceSurface(state, request.workspaceId)
    showWorkspaceTabs(state, request.workspaceId)
    if (!currentBrowserLinkMatch(useAppStore.getState(), destination, result)) {
      return { status: 'refused' }
    }
    const activated = activateBrowserWorkspaceTab({
      worktreeId: result.worktreeId,
      workspaceId: result.browserWorkspaceId,
      pageId: result.browserPageId,
      executionHostId: result.executionHostId
    })
    if (!activated) {
      return { status: 'refused' }
    }
    focusOpenedBrowserLink(result)
    return { status: 'opened', result }
  }
  // No negotiated browser.tabCreate contract proves strict placement on every peer yet.
  if (context.linkIntent?.targetGroupId) {
    return { status: 'unsupported' }
  }
  return { status: 'create', groupId: selection.groupId, split: selection.split }
}

export function materializedBrowserLinkOutcome(
  request: OpenWorkspaceBrowserTabRequest,
  destination: BrowserLinkDestination,
  remotePageId: string
): BrowserOpenOutcome {
  if (request.linkContext?.isCurrentRequest?.() === false) {
    return { status: 'superseded' }
  }
  const state = useAppStore.getState()
  if (!ownsBrowserRoute(state, request, destination)) {
    return { status: 'refused' }
  }
  for (const workspace of state.browserTabsByWorktree[request.workspaceId] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (
        handle?.staged ||
        handle?.environmentId !== destination.browserRuntimeEnvironmentId ||
        handle.remotePageId !== remotePageId
      ) {
        continue
      }
      const result = browserOpenResultForPage(state, destination, workspace.id, page.id)
      if (result) {
        return { status: 'opened', result }
      }
    }
  }
  return { status: 'failed' }
}

export function canOpenWorkspaceBrowserLink(request: OpenWorkspaceBrowserTabRequest): boolean {
  if (request.linkContext?.isCurrentRequest?.() === false) {
    request.onLinkOutcome?.({ status: 'superseded' })
    return false
  }
  // Link routing can reuse or reveal a tab before a new layout can be acknowledged.
  if (request.linkContext && request.waitForLayout) {
    request.onLinkOutcome?.({ status: 'refused' })
    return false
  }
  return true
}
