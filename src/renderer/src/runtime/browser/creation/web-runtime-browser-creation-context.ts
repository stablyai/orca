import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { subscribeLinkOpenRequests } from '../../../lib/links/link-open-request'
import {
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import { assertRuntimeManagedBrowserCreationAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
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
  showPageInStagedWebRuntimeBrowserTab,
  stageWebRuntimeBrowserTab
} from './web-runtime-browser-tab-staging'
import type { StagedWebRuntimeBrowserTab } from './web-runtime-browser-tab-staging'
import { expectsBrowserClientHosting } from '#shared/browser/client-hosting/browser-client-hosting-eligibility'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { selectWebRuntimeSessionBrowserWorktree } from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-selection'
import type {
  BrowserClientHostPlacementPreference,
  BrowserPageCreationPlacement
} from '#shared/browser/client-hosting/browser-client-host-placement'

export type WebRuntimeBrowserCreationFailureInfo = {
  stage: 'prepare' | 'create' | 'materialize'
  code: string | null
}

export function finishMaterialized(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  pageId?: string
): true {
  if (pageId) {
    args.onMaterialized?.(pageId)
  }
  return true
}

/** An address and the profile it was seen in: they only travel together. */
export type BrowserPageAddress = { url: string; profileId: string }

export type WebRuntimeBrowserTarget = {
  url: string | undefined
  profileId: string | null | undefined
  placement: BrowserPageCreationPlacement
}

export type CreateWebRuntimeSessionBrowserTabArgs = {
  worktreeId: string
  isCurrentRequest?: () => boolean
  onMaterialized?: (remotePageId: string) => void
  environmentId?: string | null
  url?: string
  profileId?: string | null
  /** Replaces `url` and `profileId` once known; the staged tab doesn't wait for it. Must not reject; not for `waitForRegistration`. */
  shownPage?: Promise<BrowserPageAddress>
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
  /** Without it the host opens pages on a desktop in the Default profile only. */
  clientPagesTakeAnyProfile: boolean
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

export function createWebRuntimeBrowserCreationContext(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  environmentId: string
): WebRuntimeBrowserCreationContext {
  const intentOwner = captureWebSessionIntentOwner(environmentId)
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId, intentOwner.pairingRevision)
  const shouldFocusOnCreate = args.focusOnCreate !== false
  const provisionalPageId = createBrowserUuid()
  const hostStatus = runtimeHostStatusEntry(readRuntimeStatuses(), environmentId)?.status
  const advertisedCapabilities = hostStatus?.capabilities ?? []
  const hostSupportsKnownPageId = advertisedCapabilities.includes(
    BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
  )
  // Match main’s placement predicate for early staging; restage from the live verdict when cached status disagrees.
  const expectsClientHosting = expectsBrowserClientHosting({
    environmentId,
    enabled: useAppStore.getState().settings?.browserClientHostedRemoteEnabled !== false,
    preference: args.placementPreference,
    deviceScope: hostStatus?.deviceScope,
    capabilities: advertisedCapabilities
  })
  return {
    args,
    environmentId,
    intentOwner,
    callEnvironment,
    shouldFocusOnCreate,
    shouldSelectWorktree: args.selectWorktree !== false,
    provisionalPageId,
    hostSupportsKnownPageId,
    clientPagesTakeAnyProfile: advertisedCapabilities.includes(
      BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY
    ),
    expectsClientHosting,
    frameDrawn: isFrameDrawnServerWorkspace(environmentId, args.worktreeId),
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

export function stageWebRuntimeBrowserCreation(context: WebRuntimeBrowserCreationContext): void {
  const { args, environmentId, intentOwner, provisionalPageId, shouldFocusOnCreate } = context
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
    activate: shouldFocusOnCreate,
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

/** What the create asks for, which the staged row shows too. A shown page keeps its profile, so it stays on a host that can't open that profile here. */
export function takeShownPage(
  context: WebRuntimeBrowserCreationContext,
  placement: BrowserPageCreationPlacement,
  shown: BrowserPageAddress | undefined
): WebRuntimeBrowserTarget {
  if (!shown) {
    return { url: context.args.url, profileId: context.args.profileId, placement }
  }
  const opensHere = shown.profileId === 'default' || context.clientPagesTakeAnyProfile
  const target = { ...shown, placement: opensHere ? placement : { kind: 'server' as const } }
  restageWebRuntimeBrowserCreation(context, target.placement.kind === 'client')
  if (context.staged) {
    showPageInStagedWebRuntimeBrowserTab(context.staged, context.args.worktreeId, shown)
  }
  return target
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
