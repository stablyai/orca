import {
  takeKagiPrivateInitialNavigation,
  discardKagiPrivateInitialNavigation
} from '@/lib/kagi-private-initial-navigation'
import { useAppStore } from '@/store/index'
import {
  browserGuestPreservesRequestedDocument,
  subscribeBrowserGuestMetadata
} from '../metadata/browser-guest-metadata-cache'
import { getBrowserDisplayTitle } from '../../../../../../shared/browser/browser-display-title'
import { publishNativeChatVisualGuestTheme } from '@/components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher'
import { normalizeBrowserGuestSrc } from '../../../../../../shared/browser/extensions/browser-extension-url'
import '../../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import { parkBrowserPageViewport } from '../viewport/browser-page-viewport'
import { subscribeBrowserSystemResume } from '../recovery/browser-system-resume'
import {
  BROWSER_GUEST_DISCARDED,
  BROWSER_GUEST_LOST_DURING_DISCARD,
  isBrowserPageRendererRecoveryPending,
  moveFocusToRendererBeforeWebviewDetach
} from '../webview-registry'
import type { AttachBrowserPageWebviewArgs } from './attach-browser-page-webview'
import { createBrowserPageWebviewGuestSession } from './browser-page-webview-guest-session'
import {
  bindBrowserPageDeferredAttachFailureHandler,
  failedBrowserPageAttachments,
  isBrowserPageAttachWaiting,
  resumeMountedBrowserPageAttach,
  startBrowserPageDeferredAttach
} from './browser-page-deferred-attach'
import { createBrowserPageWebviewLoadingHandlers } from './browser-page-webview-loading-handlers'
import { createBrowserPageWebviewNavigationHandlers } from './browser-page-webview-navigation-handlers'

export function bindBrowserPageWebviewListeners({
  container,
  webview,
  needsInitialNavigation,
  onContainerDragOver,
  onContainerDrop,
  dismissAddressBarSuggestions,
  args
}: {
  container: HTMLDivElement
  webview: Electron.WebviewTag
  needsInitialNavigation: boolean
  onContainerDragOver: (event: globalThis.DragEvent) => void
  onContainerDrop: (event: globalThis.DragEvent) => void
  dismissAddressBarSuggestions: () => void
  args: AttachBrowserPageWebviewArgs
}): () => void {
  const {
    browserTabId,
    browserTabUrl,
    workspaceId,
    worktreeId,
    sessionProfileId,
    webviewRef,
    isPaintableRef,
    guestRecoveryPendingRef,
    browserTabUrlRef,
    addressBarValueRef,
    activeLoadFailureRef,
    recoveryNavigationValidationRef,
    keepAddressBarFocusRef,
    viewportPresetIdRef,
    onUpdatePageStateRef,
    setGuestRecoveryGeneration,
    focusAddressBarNow,
    syncBrowserAnnotationViewportBridge,
    faviconUrlRef,
    addressBarInputRef,
    lastKnownWebviewUrlRef,
    invalidateBrowserAnnotationDocumentRef,
    onSetUrlRef,
    setBrowserOverlayViewport,
    setAddressBarValue,
    addBrowserHistoryEntryRef,
    annotationViewportBridgeTokenRef,
    initialBrowserUrlRef,
    validateVisibleGuestRegistrationRef,
    retryGuestRecoveryRef,
    setFindOpen
  } = args

  const { guestRecovery, handleDidAttach, handleDomReady, handleGuestDestroyed } =
    createBrowserPageWebviewGuestSession({
      webview,
      browserTabId,
      workspaceId,
      worktreeId,
      sessionProfileId,
      webviewRef,
      isPaintableRef,
      guestRecoveryPendingRef,
      browserTabUrlRef,
      addressBarValueRef,
      activeLoadFailureRef,
      recoveryNavigationValidationRef,
      keepAddressBarFocusRef,
      viewportPresetIdRef,
      onUpdatePageStateRef,
      setGuestRecoveryGeneration,
      focusAddressBarNow,
      syncBrowserAnnotationViewportBridge
    })

  const { handleDidStopLoading, handleFailLoad } = createBrowserPageWebviewLoadingHandlers({
    webview,
    browserTabId,
    faviconUrlRef,
    browserTabUrlRef,
    addressBarValueRef,
    addressBarInputRef,
    activeLoadFailureRef,
    lastKnownWebviewUrlRef,
    keepAddressBarFocusRef,
    recoveryNavigationValidationRef,
    onUpdatePageStateRef,
    onSetUrlRef,
    setAddressBarValue,
    focusAddressBarNow
  })

  const {
    handleDidStartNavigation,
    handleDidRedirectNavigation,
    handleFullDidNavigate,
    handleDidNavigateInPage,
    handleTitleUpdate,
    handleFaviconUpdate,
    handleAnnotationViewportMessage
  } = createBrowserPageWebviewNavigationHandlers({
    webview,
    browserTabId,
    browserTabUrl,
    invalidateBrowserAnnotationDocumentRef,
    recoveryNavigationValidationRef,
    activeLoadFailureRef,
    lastKnownWebviewUrlRef,
    addressBarInputRef,
    onSetUrlRef,
    onUpdatePageStateRef,
    addBrowserHistoryEntryRef,
    faviconUrlRef,
    setAddressBarValue,
    annotationViewportBridgeTokenRef,
    setBrowserOverlayViewport
  })

  const unsubscribeSystemResumed = subscribeBrowserSystemResume(guestRecovery.validateAfterResume)
  validateVisibleGuestRegistrationRef.current = guestRecovery.validateAfterResume
  retryGuestRecoveryRef.current = guestRecovery.retryRecovery

  webview.addEventListener('did-attach', handleDidAttach)
  const attachedNavigationReady = (): void => {
    delete webview.dataset.orcaAttachPending
  }
  webview.addEventListener('did-finish-load', attachedNavigationReady)
  webview.addEventListener('did-fail-load', attachedNavigationReady)
  webview.addEventListener('dom-ready', handleDomReady)
  webview.addEventListener('render-process-gone', guestRecovery.recoverRenderer)
  webview.addEventListener('destroyed', handleGuestDestroyed)
  webview.addEventListener(BROWSER_GUEST_LOST_DURING_DISCARD, guestRecovery.recoverRenderer)
  const restoreVisibleDiscard = (): void => {
    if (isPaintableRef.current) {
      setGuestRecoveryGeneration((generation) => generation + 1)
    }
  }
  webview.addEventListener(BROWSER_GUEST_DISCARDED, restoreVisibleDiscard)
  webview.addEventListener('focus', dismissAddressBarSuggestions)
  webview.addEventListener('did-start-navigation', handleDidStartNavigation)
  webview.addEventListener('did-redirect-navigation', handleDidRedirectNavigation)
  // Why: close find only on full 'did-navigate', not the shared handler, which also fires on SPA in-page hash/pushState changes.
  const handleFindCloseOnNavigate = (): void => {
    setFindOpen(false)
    const recovery = recoveryNavigationValidationRef.current
    if (recovery?.started) {
      recovery.committed = true
    }
  }

  webview.addEventListener('did-navigate', handleFindCloseOnNavigate)
  webview.addEventListener('page-favicon-updated', handleFaviconUpdate)
  webview.addEventListener('did-fail-load', handleFailLoad)
  webview.addEventListener('console-message', handleAnnotationViewportMessage)

  const unsubscribeMetadata = subscribeBrowserGuestMetadata(browserTabId, webview, (metadata) => {
    if (!metadata || metadata.kind === 'retired') {
      return
    }
    const page = useAppStore
      .getState()
      .browserPagesByWorkspace[workspaceId]?.find((page) => page.id === browserTabId)
    if (!page) {
      return
    }
    const { kind, url, title, loading, canGoBack, canGoForward } = metadata
    if (metadata.loadError) {
      activeLoadFailureRef.current = metadata.loadError
    }
    const presentDocument =
      Boolean(url) &&
      !metadata.errorPage &&
      !metadata.loadError &&
      !metadata.hasCertificateFailure &&
      !browserGuestPreservesRequestedDocument(webview, url, page.url)
    if (kind === 'navigation') {
      handleFullDidNavigate({ url })
    } else if (
      kind === 'in-page' ||
      (kind === 'snapshot' && loading && presentDocument && !activeLoadFailureRef.current)
    ) {
      handleDidNavigateInPage({ url })
    }
    if (kind === 'title' && presentDocument && !activeLoadFailureRef.current) {
      handleTitleUpdate({ title })
    }
    const settlement =
      kind === 'stop' || (kind === 'snapshot' && !loading) ? handleDidStopLoading() : null
    onUpdatePageStateRef.current(browserTabId, {
      ...settlement,
      ...(presentDocument && !activeLoadFailureRef.current
        ? { title: getBrowserDisplayTitle(title, url) }
        : {}),
      canGoBack,
      canGoForward,
      ...(metadata.loadError
        ? { loadError: metadata.loadError }
        : kind === 'navigation'
          ? { loadError: activeLoadFailureRef.current }
          : {}),
      loading
    })
  })

  const attachFailure = bindBrowserPageDeferredAttachFailureHandler(webview, guestRecovery)
  const failure = failedBrowserPageAttachments.get(browserTabId)
  const samePartition = failure?.partition === args.webviewPartition
  const retry = needsInitialNavigation && samePartition && failure.retry === true
  if (!retry && samePartition) {
    attachFailure.failAttach(failure)
  } else if (needsInitialNavigation) {
    failedBrowserPageAttachments.delete(browserTabId)
    publishNativeChatVisualGuestTheme()
    const requestedUrl = retry ? failure.requestedUrl : undefined
    const initialUrl =
      normalizeBrowserGuestSrc(requestedUrl ?? initialBrowserUrlRef.current) ??
      ORCA_BROWSER_BLANK_URL
    lastKnownWebviewUrlRef.current = initialUrl
    webview.dataset.orcaAttachPending = 'true'
    startBrowserPageDeferredAttach({
      webview,
      browserTabId,
      initialUrl: takeKagiPrivateInitialNavigation(
        browserTabId,
        requestedUrl ?? browserTabUrlRef.current,
        initialUrl
      ),
      lastKnownWebviewUrlRef,
      requestedUrl,
      retry
    })
  } else {
    resumeMountedBrowserPageAttach({
      webview,
      isPaintable: isPaintableRef.current,
      isRendererRecoveryPending: isBrowserPageRendererRecoveryPending(browserTabId),
      onRecoverRenderer: guestRecovery.recoverRenderer,
      onValidateAfterResume: guestRecovery.validateAfterResume
    })
  }

  return () => {
    attachFailure.unbind()
    webview.removeEventListener('did-finish-load', attachedNavigationReady)
    webview.removeEventListener('did-fail-load', attachedNavigationReady)
    // A parked page still waiting to attach opens its latest address when main answers; keep the
    // private request it queued for that. Close and purge discard it, and it expires on its own.
    if (!isBrowserPageAttachWaiting(webview) && !webview.dataset.orcaAttachRequestedUrl) {
      discardKagiPrivateInitialNavigation(browserTabId)
    }
    unsubscribeMetadata()
    webview.removeEventListener('did-attach', handleDidAttach)
    webview.removeEventListener('dom-ready', handleDomReady)
    webview.removeEventListener('render-process-gone', guestRecovery.recoverRenderer)
    webview.removeEventListener('destroyed', handleGuestDestroyed)
    webview.removeEventListener(BROWSER_GUEST_LOST_DURING_DISCARD, guestRecovery.recoverRenderer)
    webview.removeEventListener(BROWSER_GUEST_DISCARDED, restoreVisibleDiscard)
    webview.removeEventListener('focus', dismissAddressBarSuggestions)
    webview.removeEventListener('did-start-navigation', handleDidStartNavigation)
    webview.removeEventListener('did-redirect-navigation', handleDidRedirectNavigation)
    webview.removeEventListener('did-navigate', handleFindCloseOnNavigate)
    webview.removeEventListener('page-favicon-updated', handleFaviconUpdate)
    webview.removeEventListener('did-fail-load', handleFailLoad)
    webview.removeEventListener('console-message', handleAnnotationViewportMessage)
    container.removeEventListener('dragover', onContainerDragOver)
    container.removeEventListener('drop', onContainerDrop)
    unsubscribeSystemResumed()
    guestRecovery.dispose()
    if (validateVisibleGuestRegistrationRef.current === guestRecovery.validateAfterResume) {
      validateVisibleGuestRegistrationRef.current = () => {}
    }
    if (retryGuestRecoveryRef.current === guestRecovery.retryRecovery) {
      retryGuestRecoveryRef.current = () => {}
    }

    if (webviewRef.current === webview) {
      webviewRef.current = null
    }

    // Why: park the viewport on chrome unmount (worktree switch) to keep the guest alive; destroy only on explicit close.
    moveFocusToRendererBeforeWebviewDetach(webview)
    parkBrowserPageViewport(browserTabId)
  }
}
