import { translate } from '../../../i18n/i18n'
import { useAppStore } from '../../../store/index'
import { canUseSharedPairedLocalSplitLayout } from '../../workspace-layout/server/paired-local-split-layout-controller'
import {
  isSeparatePairedSplitLayoutActiveForHost,
  recordPairedLocalPendingTabPlacement
} from '../../workspace-layout/server/paired-local-split-layout-pending'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { hasMaterializedWebRuntimeBrowserPage } from './web-runtime-browser-materialization'
import { waitForWebRuntimeBrowserPageMaterialization } from './web-runtime-browser-materialization-wait'
import {
  isStagedWebRuntimeBrowserTabLive,
  resolveStagedWebRuntimeBrowserTabGroupId,
  StagedWebRuntimeBrowserTabCancelledError
} from './web-runtime-browser-tab-staging'
import {
  completeWebRuntimeBrowserCreation,
  createWebRuntimeBrowserCreationContext,
  finishMaterialized,
  rehomeWebRuntimeBrowserCreation,
  resolveWebRuntimeBrowserClientTargetGroupId,
  restageWebRuntimeBrowserCreation,
  stageWebRuntimeBrowserCreation
} from './web-runtime-browser-creation-context'
import type { CreateWebRuntimeSessionBrowserTabArgs } from './web-runtime-browser-creation-context'
import { browserCreateErrorForLog } from './web-runtime-browser-create-failure-code'
import {
  finishWebRuntimeBrowserCreationFailure,
  prepareWebRuntimeBrowserCreationFailure
} from './web-runtime-browser-creation-failure'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { registerPairedBrowserTabCreator } from '../../../store/slices/browser/tabs/paired-browser-tab-creator'
import {
  readBrowserTabCloseResult,
  readBrowserTabCreateResult
} from './web-runtime-browser-create-replies'
import {
  awaitFrameDrawnTargetGroup,
  captureFrameDrawnTargetGroup,
  frameDrawnCreatePlace,
  settleFrameDrawnBrowserCreate,
  waitForLayoutFrame
} from './web-runtime-browser-frame-drawn-create'
import type { BrowserPageCreationPlacement } from '#shared/browser/client-hosting/browser-client-host-placement'
import {
  assertCurrentNavigationRequest,
  finishCreatedBrowserNavigation,
  navigateCreatedWebRuntimeBrowserTab
} from './web-runtime-browser-created-tab-goto'
import * as pendingInitialOpen from '@/lib/browser/navigation/remote-browser-initial-open'

function resolveSeparateBrowserCreatePlacement(
  environmentId: string,
  context: Parameters<typeof frameDrawnCreatePlace>[0],
  targetGroup: Parameters<typeof frameDrawnCreatePlace>[1]
): {
  serverPlacement: { targetGroupId?: string; afterTabId?: string }
  recordCreatedPage: (pageId: string) => void
} {
  const { args } = context
  const separate =
    isSeparatePairedSplitLayoutActiveForHost(
      useAppStore.getState().settings,
      environmentId,
      args.worktreeId
    ) && canUseSharedPairedLocalSplitLayout(environmentId, args.worktreeId)
  if (!separate) {
    return {
      serverPlacement: {
        ...(args.targetGroupId ? { targetGroupId: args.targetGroupId } : {}),
        ...frameDrawnCreatePlace(context, targetGroup)
      },
      recordCreatedPage: () => {}
    }
  }
  const localGroupId =
    (context.staged
      ? resolveStagedWebRuntimeBrowserTabGroupId(context.staged, args.worktreeId)
      : undefined) ?? resolveWebRuntimeBrowserClientTargetGroupId(args)
  const pendingPlacement =
    localGroupId || args.clientAfterTabId
      ? {
          ...(localGroupId ? { groupId: localGroupId } : {}),
          ...(args.clientAfterTabId ? { afterTabId: args.clientAfterTabId } : {})
        }
      : null
  if (pendingPlacement && context.hostSupportsKnownPageId) {
    recordPairedLocalPendingTabPlacement(
      environmentId,
      args.worktreeId,
      context.provisionalPageId,
      pendingPlacement
    )
  }
  return {
    serverPlacement: {},
    recordCreatedPage: (pageId) => {
      if (pendingPlacement) {
        recordPairedLocalPendingTabPlacement(
          environmentId,
          args.worktreeId,
          pageId,
          pendingPlacement
        )
      }
    }
  }
}

export async function createWebRuntimeSessionBrowserTab(
  args: CreateWebRuntimeSessionBrowserTabArgs
): Promise<boolean> {
  const environmentId =
    args.environmentId?.trim() ??
    useAppStore.getState().settings?.activeRuntimeEnvironmentId?.trim() ??
    null
  return environmentId ? createWebRuntimeSessionBrowserTabOnHost(args, environmentId) : false
}

/** Creates the tab on the named runtime, for callers that already route by the page's owner. */
export async function createWebRuntimeSessionBrowserTabOnHost(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  environmentId: string
): Promise<boolean> {
  if (!isWebRuntimeSessionActive(environmentId)) {
    return false
  }
  const context = createWebRuntimeBrowserCreationContext(args, environmentId)
  const targetGroup = captureFrameDrawnTargetGroup(context)
  let stagedPageId: string | undefined
  let materializedPageId: string | undefined
  try {
    assertCurrentNavigationRequest(args)
    if (context.frameDrawn && !context.hostSupportsKnownPageId) {
      // Frames name the tab by its page, so the host must take this desktop's id.
      throw Object.assign(new Error('This host does not support browser panes.'), {
        code: 'capability_unsupported'
      })
    }
    stageWebRuntimeBrowserCreation(context)
    stagedPageId = context.staged?.pageId
    const placementPreference = args.placementPreference ?? 'auto'
    let placement: BrowserPageCreationPlacement = { kind: 'server' }
    // Always probe live placement: cached pre-upgrade capabilities can pin capable pairs to server placement for a catalog TTL. Incapable/unreachable hosts pay an extra round-trip (up to 15s), then create and any non-definitive-failure cleanup.
    if (placementPreference !== 'server') {
      try {
        placement = await window.api.runtimeEnvironments.prepareBrowserClientHostPlacement({
          selector: environmentId,
          expectedPairingRevision: context.intentOwner.pairingRevision,
          preference: placementPreference,
          openingTab: true
        })
      } catch (error) {
        console.warn(
          '[web-runtime-session] failed to prepare client browser host:',
          browserCreateErrorForLog(args.failureLogMode, error)
        )
        throw new Error(
          translate(
            'browser.clientHosted.preparationFailed',
            "Couldn't start the remote browser on this desktop. Check the paired connection and try again."
          ),
          { cause: error }
        )
      }
    }
    // An explicit move here must not quietly become another streamed page.
    if (placementPreference === 'client' && placement.kind !== 'client') {
      throw new Error('browser_client_host_unavailable')
    }
    await awaitFrameDrawnTargetGroup(context, targetGroup)
    restageWebRuntimeBrowserCreation(context, placement.kind === 'client')
    context.createAttempted = true
    const navigateAfterCreate =
      args.waitForRegistration === true && args.url && args.url !== 'about:blank'
    const browserPlacement = resolveSeparateBrowserCreatePlacement(
      environmentId,
      context,
      targetGroup
    )
    const created = readBrowserTabCreateResult(
      await context.callEnvironment({
        method: 'browser.tabCreate',
        params: {
          worktree: toRuntimeWorktreeSelector(args.worktreeId),
          url: navigateAfterCreate ? undefined : args.url,
          ...(context.hostSupportsKnownPageId ? { page: context.provisionalPageId } : {}),
          ...(placement.kind === 'client' ? { placement } : {}),
          profileId: args.profileId ?? undefined,
          activate: context.shouldFocusOnCreate,
          // Why: `activate` alone made every paired device — the host desktop included — jump to a
          // tab this client created. New hosts read `navigation`; old ones ignore it and keep
          // today's behavior, which is also what keeps their targetGroupId placement working.
          navigation: 'caller',
          // Why: place the new browser in the clicked split group so the host snapshot is authoritative for it (no left-snap).
          ...browserPlacement.serverPlacement,
          // Why: web clients need the local tab now; waiting for host webview registration makes the workspace appear to close.
          waitForRegistration: args.waitForRegistration ?? false
        },
        timeoutMs: 15_000
      })
    )
    context.createdPageId = created.browserPageId
    browserPlacement.recordCreatedPage(created.browserPageId)
    assertCurrentNavigationRequest(args)
    if (navigateAfterCreate && !args.initialNavigationSignal) {
      void navigateCreatedWebRuntimeBrowserTab(context, args, created.browserPageId, stagedPageId)
    }
    // Staged X removes only local rows; catch must retire the host page once create returns its ID.
    // Accepted cancellation bound: until create answers, the unnamed host page can survive up to the RPC timeout, as in unreconciled cleanup.
    const stagedClosedByUser = (): boolean =>
      context.staged !== null && !isStagedWebRuntimeBrowserTabLive(context.staged, args.worktreeId)
    if (stagedClosedByUser()) {
      throw new StagedWebRuntimeBrowserTabCancelledError()
    }
    if (!context.frameDrawn && context.releaseDrawn) {
      // Use the mirror unless the server took over this workspace with the create's frame.
      await waitForLayoutFrame(created.frameSeq, environmentId)
      context.frameDrawn = isFrameDrawnServerWorkspace(environmentId, args.worktreeId)
      if (stagedClosedByUser()) {
        throw new StagedWebRuntimeBrowserTabCancelledError()
      }
    }
    if (context.frameDrawn) {
      // Keep the placeholder staged through the initial load so creation owns a close during it.
      if (placement.kind !== 'client' && navigateAfterCreate && args.initialNavigationSignal) {
        await finishCreatedBrowserNavigation(args, context, created.browserPageId, stagedPageId)
        if (stagedClosedByUser()) {
          throw new StagedWebRuntimeBrowserTabCancelledError()
        }
      }
      // Main wrote the tab before answering: once its frame lands the placeholder is that tab.
      await settleFrameDrawnBrowserCreate(context, created, placement.kind === 'client')
      if (stagedClosedByUser()) {
        throw new StagedWebRuntimeBrowserTabCancelledError()
      }
    }
    if (context.frameDrawn && placement.kind !== 'client') {
      completeWebRuntimeBrowserCreation(context)
      pendingInitialOpen.settleRemoteBrowserPendingInitialOpen(
        navigateAfterCreate ? undefined : stagedPageId
      )
      materializedPageId = created.browserPageId
      return finishMaterialized(args, materializedPageId)
    }
    if (created.browserPageId !== context.provisionalPageId) {
      rehomeWebRuntimeBrowserCreation(context, created.browserPageId)
    }
    // Judge moved staged tabs in their current group, not the requested one.
    const resolveExpectedGroupId = (): string | undefined =>
      (context.staged
        ? resolveStagedWebRuntimeBrowserTabGroupId(context.staged, args.worktreeId)
        : undefined) ?? resolveWebRuntimeBrowserClientTargetGroupId(args)
    try {
      await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
        expectedEnvironmentPairingRevision: context.intentOwner.pairingRevision,
        acceptCurrentSnapshot: true,
        afterCurrentInFlight: true,
        errorMode: 'throw'
      })
    } catch (error) {
      if (
        !hasMaterializedWebRuntimeBrowserPage(
          useAppStore.getState(),
          environmentId,
          args.worktreeId,
          created.browserPageId,
          resolveExpectedGroupId()
        )
      ) {
        throw error
      }
    }
    const expectedGroupId = resolveExpectedGroupId()
    let materialized = hasMaterializedWebRuntimeBrowserPage(
      useAppStore.getState(),
      environmentId,
      args.worktreeId,
      created.browserPageId,
      expectedGroupId
    )
    if (!materialized) {
      materialized = await waitForWebRuntimeBrowserPageMaterialization({
        environmentId,
        worktreeId: args.worktreeId,
        remotePageId: created.browserPageId,
        ...(expectedGroupId ? { expectedGroupId } : {})
      })
    }
    if (!materialized && expectedGroupId) {
      // Older hosts may create without group targeting; retain the live tab even in the wrong split.
      materialized = hasMaterializedWebRuntimeBrowserPage(
        useAppStore.getState(),
        environmentId,
        args.worktreeId,
        created.browserPageId
      )
      if (materialized) {
        console.warn(
          '[web-runtime-session] created browser tab landed outside the requested group:',
          expectedGroupId
        )
      }
    }
    if (!materialized) {
      throw new Error('The created browser tab did not materialize in the client.')
    }
    if (navigateAfterCreate && args.initialNavigationSignal) {
      await finishCreatedBrowserNavigation(args, context, created.browserPageId, stagedPageId)
    }
    // Materialization can see a host-owned row after staged X; recheck staged liveness after the wait or success skips required host cleanup.
    if (stagedClosedByUser()) {
      throw new StagedWebRuntimeBrowserTabCancelledError()
    }
    // Materialized rows belong to the snapshot; later failures must not unwind them as staging.
    if (placement.kind === 'client') {
      markDesktopPlacedClientPage(environmentId, created.browserPageId)
    }
    completeWebRuntimeBrowserCreation(context)
    pendingInitialOpen.settleRemoteBrowserPendingInitialOpen(
      navigateAfterCreate ? undefined : stagedPageId
    )
    materializedPageId = created.browserPageId
  } catch (error) {
    pendingInitialOpen.clearRemoteBrowserPendingInitialOpen(stagedPageId)
    const failure = prepareWebRuntimeBrowserCreationFailure(context, error)
    if (failure.cleanupPageId) {
      try {
        const closeResult = readBrowserTabCloseResult(
          await context.callEnvironment({
            method: 'browser.tabClose',
            params: {
              worktree: toRuntimeWorktreeSelector(args.worktreeId),
              page: failure.cleanupPageId
            },
            timeoutMs: 15_000
          })
        )
        if (!closeResult.closed) {
          throw new Error('The paired runtime did not close the unreconciled browser tab.')
        }
        if (context.frameDrawn || context.releaseDrawn) {
          // The hold ends after the frame without the tab, so the closed placeholder never redraws.
          await waitForLayoutFrame(closeResult.frameSeq, environmentId)
        }
        await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
          expectedEnvironmentPairingRevision: context.intentOwner.pairingRevision,
          afterCurrentInFlight: true,
          errorMode: 'throw'
        })
        if (
          hasMaterializedWebRuntimeBrowserPage(
            useAppStore.getState(),
            environmentId,
            args.worktreeId,
            failure.cleanupPageId
          )
        ) {
          throw new Error('The closed browser tab remained materialized in the client.')
        }
      } catch (cleanupError) {
        if (
          !context.createdPageId &&
          context.hostSupportsKnownPageId &&
          hasRuntimeRpcErrorCode(cleanupError, 'browser_tab_not_found')
        ) {
          failure.recoveryError = null
        } else {
          failure.recoveryError = cleanupError
          console.warn(
            '[web-runtime-session] failed to clean up unreconciled browser tab:',
            browserCreateErrorForLog(args.failureLogMode, cleanupError)
          )
        }
      }
    }
    return finishWebRuntimeBrowserCreationFailure(context, failure, error)
  } finally {
    context.releaseDrawn?.()
  }
  return finishMaterialized(args, materializedPageId)
}

registerPairedBrowserTabCreator(createWebRuntimeSessionBrowserTab)

/** Local proof that this desktop asked for the page here; snapshot rebuilds keep it, a server never sets it. */
function markDesktopPlacedClientPage(environmentId: string, remotePageId: string): void {
  const state = useAppStore.getState()
  for (const [pageId, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
    if (handle.environmentId === environmentId && handle.remotePageId === remotePageId) {
      // Only on the server's own word that it landed here.
      if (!handle.placedHere && handle.placement?.kind === 'client') {
        state.setRemoteBrowserPageHandle(pageId, { ...handle, placedHere: true })
      }
      return
    }
  }
}
