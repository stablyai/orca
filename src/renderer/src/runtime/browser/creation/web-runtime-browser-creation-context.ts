import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { subscribeLinkOpenRequests } from '../../../lib/links/link-open-request'
import { BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { assertRuntimeManagedBrowserCreationAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '../../../store/index'
import {
  clearWebSessionFocusIntentIfMatches,
  peekWebSessionFocusIntent,
  recordWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  forgetWebSessionBrowserPlacement,
  markWebSessionBrowserPlacementGroupMaterialized,
  moveWebSessionBrowserPlacement,
  recordWebSessionBrowserPlacement
} from '../placement/web-session-browser-placement'
import {
  rehomeStagedWebRuntimeBrowserTab,
  restageWebRuntimeBrowserTabHostingIntent,
  stageWebRuntimeBrowserTab
} from './web-runtime-browser-tab-staging'
import type { StagedWebRuntimeBrowserTab } from './web-runtime-browser-tab-staging'
import { throwIfE2eWebRuntimeBrowserCapabilityUnavailable } from './testing/web-runtime-browser-creation-e2e-fault'
import { expectsBrowserClientHosting } from '../../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { selectWebRuntimeSessionBrowserWorktree } from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-selection'
import type { BrowserClientHostPlacementPreference } from '../../../../../shared/browser/client-hosting/browser-client-host-placement'

export type WebRuntimeBrowserCreationFailureInfo = {
  stage: 'prepare' | 'create' | 'materialize'
  code: string | null
}

export function finishMaterialized(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  pageId?: string,
  browserWorkspaceId?: string
): true {
  if (pageId) {
    args.onMaterialized?.(pageId, browserWorkspaceId)
  }
  return true
}

export type CreateWebRuntimeSessionBrowserTabArgs = {
  worktreeId: string
  /** Client-only tab placement; worktreeId remains the host RPC scope. */
  placementWorkspaceId?: string
  isCurrentRequest?: () => boolean
  onMaterialized?: (remotePageId: string, browserWorkspaceId?: string) => void
  environmentId?: string | null
  url?: string
  profileId?: string | null
  targetGroupId?: string
  clientTargetGroupId?: string
  /** Client-only unified tab id the staged row follows; never sent to the host. */
  clientAfterTabId?: string
  clientTargetGroupCreated?: boolean
  focusOnCreate?: boolean
  /** Wait until a renderer-backed host can publish the new page in its session snapshot. */
  waitForRegistration?: boolean
  initialNavigationSignal?: AbortSignal
  selectWorktree?: boolean
  stagedTitle?: string
  stagedFocusAddressBar?: boolean
  failureLogMode?: 'details' | 'operation-only'
  /** Receives a failure's stage and known machine code (from its first error, not cleanup's). */
  onFailure?: (failure: WebRuntimeBrowserCreationFailureInfo) => void
  placementPreference?: BrowserClientHostPlacementPreference
}

export type WebRuntimeBrowserCreationContext = {
  args: CreateWebRuntimeSessionBrowserTabArgs
  environmentId: string
  intentOwner: ReturnType<typeof captureWebSessionIntentOwner>
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>
  shouldFocusOnCreate: boolean
  shouldSelectWorktree: boolean
  provisionalPageId: string
  hostSupportsKnownPageId: boolean
  expectsClientHosting: boolean
  /** The server's frames draw this workspace: its main writes the tab before the page starts. */
  frameDrawn: boolean
  unsubscribeFocusGuard: () => void
  guardedPageId: string
  createdPageId: string | null
  createAttempted: boolean
  staged: StagedWebRuntimeBrowserTab | null
  /** Ends the placeholder's drawn hold; runs once the create settled, whatever its outcome. */
  releaseDrawn?: () => void
  expectedCurrentLocalTabId?: string | null
}

/** Capture source ownership, placement, and selection policy before staging a runtime browser tab. */
export function createWebRuntimeBrowserCreationContext(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  environmentId: string
): WebRuntimeBrowserCreationContext {
  const intentOwner = captureWebSessionIntentOwner(environmentId)
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId, intentOwner.pairingRevision)
  const shouldFocusOnCreate = args.focusOnCreate !== false && !args.placementWorkspaceId
  const provisionalPageId = createBrowserUuid()
  const advertisedCapabilities =
    readRuntimeStatuses()?.get(environmentId)?.status?.capabilities ?? []
  const hostSupportsKnownPageId = advertisedCapabilities.includes(
    BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
  )
  // Match main’s placement predicate for early staging; restage from the live verdict when cached status disagrees.
  const expectsClientHosting = expectsBrowserClientHosting({
    enabled: useAppStore.getState().settings?.browserClientHostedRemoteEnabled !== false,
    preference: args.placementPreference,
    deviceScope: readRuntimeStatuses()?.get(environmentId)?.status?.deviceScope,
    capabilities: advertisedCapabilities
  })
  return {
    args,
    environmentId,
    intentOwner,
    callEnvironment,
    shouldFocusOnCreate,
    shouldSelectWorktree: args.selectWorktree !== false && !args.placementWorkspaceId,
    provisionalPageId,
    hostSupportsKnownPageId,
    expectsClientHosting,
    // Switch point: only a layout-owner build draws server workspaces from frames.
    frameDrawn:
      ORCA_LAYOUT_OWNER_IS_MAIN && isFrameDrawnServerWorkspace(environmentId, args.worktreeId),
    unsubscribeFocusGuard: (): void => {},
    guardedPageId: provisionalPageId,
    createdPageId: null,
    createAttempted: false,
    staged: null
  }
}

// With an anchor, only explicit client destinations count; host targetGroupId would pin staging outside the source group.
export function resolveWebRuntimeBrowserClientTargetGroupId(
  args: CreateWebRuntimeSessionBrowserTabArgs
): string | undefined {
  return args.clientAfterTabId
    ? args.clientTargetGroupId
    : (args.clientTargetGroupId ?? args.targetGroupId)
}

/** Publish the pending browser view at its requested client placement before the host creates its page. */
export function stageWebRuntimeBrowserCreation(context: WebRuntimeBrowserCreationContext): void {
  const { args, environmentId, intentOwner, provisionalPageId, shouldFocusOnCreate } = context
  throwIfE2eWebRuntimeBrowserCapabilityUnavailable()
  assertRuntimeManagedBrowserCreationAvailable(useAppStore.getState(), environmentId)
  if (args.clientTargetGroupId) {
    recordWebSessionBrowserPlacement({
      environmentId,
      worktreeId: args.worktreeId,
      remotePageId: provisionalPageId,
      groupId: args.clientTargetGroupId,
      callerCreatedGroup: args.clientTargetGroupCreated
    })
  }
  if (context.shouldSelectWorktree) {
    selectWebRuntimeSessionBrowserWorktree(args.worktreeId, environmentId)
  }
  const stagedTargetGroupId = resolveWebRuntimeBrowserClientTargetGroupId(args)
  // Stage before host round-trips so the strip responds immediately.
  context.staged = stageWebRuntimeBrowserTab({
    environmentId,
    worktreeId: args.worktreeId,
    remotePageId: provisionalPageId,
    placementWorkspaceId: args.placementWorkspaceId,
    activate: args.focusOnCreate !== false,
    ...(args.url !== undefined ? { url: args.url } : {}),
    ...(args.stagedTitle !== undefined ? { title: args.stagedTitle } : {}),
    ...(args.profileId !== undefined ? { profileId: args.profileId } : {}),
    ...(stagedTargetGroupId ? { targetGroupId: stagedTargetGroupId } : {}),
    ...(args.clientAfterTabId ? { afterTabId: args.clientAfterTabId } : {}),
    ...(args.stagedFocusAddressBar !== undefined
      ? { focusAddressBar: args.stagedFocusAddressBar }
      : {}),
    clientHosted: context.expectsClientHosting,
    frameDrawn: context.frameDrawn
  })
  context.releaseDrawn = context.staged?.releaseDrawn
  // Arm focus guard against staged state before awaiting; sampling later mistakes intervening navigation for the baseline and steals focus.
  const initialFocusState = shouldFocusOnCreate ? useAppStore.getState() : null
  const expectedActiveWorktreeId = initialFocusState?.activeWorktreeId
  const expectedActiveWorkspaceExecutionHostId = initialFocusState?.activeWorkspaceExecutionHostId
  context.expectedCurrentLocalTabId = initialFocusState
    ? resolveWebSessionVisibleTabId(initialFocusState, args.worktreeId)
    : null
  if (shouldFocusOnCreate && matchesWebSessionIntentOwner(intentOwner)) {
    recordWebSessionFocusIntent(
      intentOwner,
      args.worktreeId,
      provisionalPageId,
      undefined,
      context.expectedCurrentLocalTabId
    )
    context.unsubscribeFocusGuard = useAppStore.subscribe((state, previousState) => {
      if (
        state.activeBrowserTabIdByWorktree === previousState.activeBrowserTabIdByWorktree &&
        state.activeFileIdByWorktree === previousState.activeFileIdByWorktree &&
        // Visible tab resolution reads groups, so group-only focus moves must re-evaluate it.
        state.activeGroupIdByWorktree === previousState.activeGroupIdByWorktree &&
        state.activeTabIdByWorktree === previousState.activeTabIdByWorktree &&
        state.activeTabType === previousState.activeTabType &&
        state.activeTabTypeByWorktree === previousState.activeTabTypeByWorktree &&
        state.activeWorktreeId === previousState.activeWorktreeId &&
        state.activeWorkspaceExecutionHostId === previousState.activeWorkspaceExecutionHostId &&
        state.groupsByWorktree === previousState.groupsByWorktree &&
        state.unifiedTabsByWorktree === previousState.unifiedTabsByWorktree
      ) {
        return
      }
      if (
        state.activeWorktreeId === expectedActiveWorktreeId &&
        state.activeWorkspaceExecutionHostId === expectedActiveWorkspaceExecutionHostId &&
        resolveWebSessionVisibleTabId(state, args.worktreeId) === context.expectedCurrentLocalTabId
      ) {
        return
      }
      clearWebSessionFocusIntentIfMatches(intentOwner, args.worktreeId, context.guardedPageId)
      context.unsubscribeFocusGuard()
    })
  }
  if (args.isCurrentRequest) {
    const unsubscribeState = context.unsubscribeFocusGuard
    const unsubscribeRequests = subscribeLinkOpenRequests(() => {
      if (args.isCurrentRequest?.() === false) {
        clearWebSessionFocusIntentIfMatches(intentOwner, args.worktreeId, context.guardedPageId)
        context.unsubscribeFocusGuard()
      }
    })
    context.unsubscribeFocusGuard = () => {
      unsubscribeState()
      unsubscribeRequests()
    }
  }
}

export function restageWebRuntimeBrowserCreation(
  context: WebRuntimeBrowserCreationContext,
  clientHosted: boolean
): void {
  if (context.staged) {
    context.staged = restageWebRuntimeBrowserTabHostingIntent(context.staged, {
      environmentId: context.environmentId,
      worktreeId: context.args.worktreeId,
      remotePageId: context.provisionalPageId,
      clientHosted,
      url: context.args.url
    })
  }
}

export function rehomeWebRuntimeBrowserCreation(
  context: WebRuntimeBrowserCreationContext,
  remotePageId: string
): void {
  const { args, environmentId, intentOwner, provisionalPageId } = context
  moveWebSessionBrowserPlacement({
    environmentId,
    worktreeId: args.worktreeId,
    fromRemotePageId: provisionalPageId,
    toRemotePageId: remotePageId
  })
  if (context.staged) {
    context.staged = rehomeStagedWebRuntimeBrowserTab(context.staged, {
      environmentId,
      worktreeId: args.worktreeId,
      remotePageId
    })
  }
  const focusIntent = context.shouldFocusOnCreate
    ? peekWebSessionFocusIntent(intentOwner, args.worktreeId)
    : null
  if (focusIntent?.hostTabId === provisionalPageId) {
    recordWebSessionFocusIntent(
      intentOwner,
      args.worktreeId,
      remotePageId,
      undefined,
      focusIntent.expectedCurrentLocalTabId
    )
  }
  context.guardedPageId = remotePageId
}

export function completeWebRuntimeBrowserCreation(context: WebRuntimeBrowserCreationContext): true {
  const { args, environmentId, intentOwner, guardedPageId } = context
  context.staged = null
  const remainingFocusIntent = context.shouldFocusOnCreate
    ? peekWebSessionFocusIntent(intentOwner, args.worktreeId)
    : null
  if (
    remainingFocusIntent?.hostTabId === guardedPageId &&
    remainingFocusIntent.expectedCurrentLocalTabId === context.expectedCurrentLocalTabId
  ) {
    clearWebSessionFocusIntentIfMatches(intentOwner, args.worktreeId, guardedPageId)
  }
  context.unsubscribeFocusGuard()
  if (args.clientTargetGroupId) {
    markWebSessionBrowserPlacementGroupMaterialized({
      worktreeId: args.worktreeId,
      groupId: args.clientTargetGroupId
    })
  }
  forgetWebSessionBrowserPlacement({
    environmentId,
    worktreeId: args.worktreeId,
    remotePageId: guardedPageId
  })
  return true
}
