import { useClientHostedPageInitialization } from '../../navigate/use-client-hosted-page-initialization'
import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useBrowserAgentCursor } from '../../agent-cursor/use-browser-agent-cursor'
import { useAppStore } from '@/store/index'
import { createBrowserClientPageLoadFailureHandler } from '../../navigate/browser-client-page-guest-metadata'
import {
  browserGuestPreservesRequestedDocument,
  subscribeBrowserGuestMetadata
} from '@/lib/browser/guest/browser-guest-metadata-cache'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { reportBrowserGuestReadFavicon } from '@/lib/browser/guest/browser-guest-id'
import { attachBrowserClientPageToViewport } from '../../host-guest/client-pages/browser-client-page-renderer-installation'
import { useBrowserClientHostedPopupNotices } from '../../navigate/browser-client-hosted-popup-notices'
import { useBrowserClientHostedPermissionNotices } from '../../navigate/browser-client-hosted-permission-notices'
import { useClientHostedBrowserIntroTour } from './use-client-hosted-browser-intro-tour'
import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import { ensureBrowserClientHostOnRuntimeContact } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import { ClientHostedBrowserPageStandIn } from './client-hosted-browser-page-stand-in'
import { useClientHostedPageAttachment } from './use-client-hosted-page-attachment'
import { useClientHostedPageRestartVerdict } from '@/diagnostics/telemetry/client-hosted-page-restart-telemetry'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { watchBrowserClientPageGuestLoss } from '../../host-guest/recovery/browser-client-page-guest-loss'
import { useClientHostedBrowserAnnotate } from '../../annotate/use-client-hosted-browser-annotate'
import { ClientHostedBrowserPageOverlays } from './client-hosted-browser-page-overlays'
import { ClientHostedBrowserPageToolbar } from './client-hosted-browser-page-toolbar'
import { bindBrowserClientPageChromeListeners } from './browser-client-page-chrome-listeners'
import {
  ClientHostedBrowserPageBox,
  useClientHostedBrowserPageViewport
} from './client-hosted-browser-page-box'
import { BrowserPageContextMenu } from '../context-menu/browser-page-context-menu'
import { useBrowserPageChromeFocus } from '../focus/use-browser-page-chrome-focus'
import { useBrowserAddressBarEditSession } from '../address-bar/use-browser-address-bar-edit-session'
import { useBrowserPageFindShortcuts } from '../find/use-browser-page-find-shortcuts'
import { useWebviewGuestFocus } from '../focus/browser-page-guest-focus'
import { useBrowserPageWebviewShortcuts } from '../../host-guest/input/use-browser-page-webview-shortcuts'
import { useBrowserPageZoomFeedback } from '../../host-guest/viewport/use-browser-page-zoom-feedback'
import { ClientHostedBrowserLoadFailure } from '../../navigate/client-hosted-browser-load-failure'
import { useClientHostedPageUrlSubmission } from '../../navigate/use-client-hosted-page-url-submission'
import { useWorkspaceDocPageFileDrop } from '../../navigate/browser-page-workspace-file-drop'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { useBrowserPageReloadActions } from '../../navigate/use-browser-page-reload-actions'
import { consumeBrowserPageDeferredNavigation } from '@/lib/browser/navigation/browser-page-deferred-navigation'
import { getBrowserDisplayTitle } from '#shared/browser/browser-display-title'
import type { ClientHostedBrowserPagePaneProps as Props } from '../../describe-page/browser-page-types'
import { BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME } from '@/lib/browser/guest/browser-page-viewport'
import { useHasFixedPageViewport } from '@/lib/browser/guest/browser-page-agent-viewport'
import { BrowserDevToolsDock } from '../../devtools-dock/BrowserDevToolsDock'
import { useBrowserDevToolsDockPageFlex } from '../../devtools-dock/browser-devtools-docked-pages'
import { useClientHostedPageSidePanelRoom } from './use-client-hosted-page-side-panel-room'
import { createGuestHistoryVisitCounter, reportsGuestUrl } from './client-hosted-guest-history'
import { appStoreActions } from '@/store/actions'

export function ClientHostedBrowserPagePane(props: Props) {
  const {
    browserTab,
    workspaceId,
    runtimeEnvironmentId,
    worktreeId,
    placement,
    isActive,
    chromeShortcutScope,
    onUpdatePageState,
    onSetUrl
  } = props
  const viewportPresetId = browserTab.viewportPresetId ?? null
  const hasFixedViewport = useHasFixedPageViewport(browserTab.id, viewportPresetId)
  const pageBox = useClientHostedBrowserPageViewport(browserTab.id, viewportPresetId)
  const devToolsPageFlex = useBrowserDevToolsDockPageFlex(browserTab.id)
  const sidePanelRoom = useClientHostedPageSidePanelRoom(browserTab.id)
  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const addressBarInputRef = useRef<HTMLInputElement | null>(null)
  const viewportContainerRef = useRef<HTMLDivElement | null>(null)
  const dismissAddressBarSuggestionsRef = useRef<(() => void) | null>(null)
  // Seed retained failures from the page: a fresh null on remount would clear both the error and its certificate record.
  const loadFailureRef = useRef<BrowserGuestMetadata['loadError']>(browserTab.loadError ?? null)
  const onUpdatePageStateRef = useRef(onUpdatePageState)
  const isActiveRef = useRef(isActive)
  const ownHostClientId = readBrowserClientHostId()
  const browserHostClientId = placement?.browserHostClientId ?? null
  const browserHostGeneration = placement?.browserHostGeneration ?? null
  const pageHostGeneration = placement?.pageHostGeneration ?? null
  const mayHostHere =
    ownHostClientId !== null &&
    (!browserHostClientId ||
      browserHostClientId === ownHostClientId ||
      browserHostClientId === RESTORED_BROWSER_CLIENT_HOST_ID)
  const attach = useClientHostedPageAttachment(browserTab.id, onUpdatePageState, loadFailureRef, {
    runtimeEnvironmentId,
    worktreeId,
    mayHostHere
  })
  const {
    attachmentError,
    setAttachmentError,
    noteSettledNavigation,
    wakeWhenShown,
    recoverLostGuest
  } = attach
  const [findOpen, setFindOpen] = useState(false)
  const [paneRoot, setPaneRoot] = useState<HTMLDivElement | null>(null)
  const updatePageStateFromGuest = useEffectEvent(onUpdatePageState)
  const setUrlFromGuest = useEffectEvent(onSetUrl)
  const recordHistoryFromGuest = useEffectEvent(appStoreActions.addBrowserHistoryEntry)
  const initialization = useClientHostedPageInitialization(props, attachmentError, loadFailureRef)
  const environmentReachable = useRuntimeHostStatusSelector(
    runtimeEnvironmentId,
    (e) => !!e?.status
  )
  const { noteDocumentLoaded, noteReload } = useClientHostedPageRestartVerdict({
    ...initialization,
    browserPageId: browserTab.id,
    environmentReachable,
    isActive,
    hasLoadError: Boolean(browserTab.loadError),
    placementPending: placement === null,
    isPageOpen: () =>
      !!useAppStore
        .getState()
        .browserPagesByWorkspace[workspaceId]?.some((p) => p.id === browserTab.id),
    isRestoredFromSession: () =>
      useAppStore.getState().remoteBrowserPageHandlesByPageId[browserTab.id]
        ?.restoredFromSession === true
  })
  useLayoutEffect(() => {
    onUpdatePageStateRef.current = onUpdatePageState
    isActiveRef.current = isActive
  }, [isActive, onUpdatePageState])

  const guestFocus = useWebviewGuestFocus(webviewRef)
  const shortcutOwner = { browserTabId: browserTab.id, workspaceId, isActive, chromeShortcutScope }
  const { startAddressBarFocusGrab } = useBrowserPageChromeFocus({
    ...shortcutOwner,
    addressBarInputRef,
    guestFocus
  })
  const { addressBarValue, setAddressBarValue, addressBarEditSession } =
    useBrowserAddressBarEditSession({
      page: browserTab,
      addressBarInputRef,
      startAddressBarFocusGrab
    })
  const zoom = useBrowserPageZoomFeedback()
  const reload = useBrowserPageReloadActions({
    browserTab: initialization.reloadPage,
    onInitializationAction: initialization.initializationAction,
    webviewRef,
    onUpdatePageStateRef,
    onReload: noteReload,
    ...attach.reloadRecovery
  })

  useBrowserClientHostedPopupNotices(browserTab.id)
  useBrowserClientHostedPermissionNotices(browserTab.id)
  useClientHostedBrowserIntroTour(runtimeEnvironmentId, isActive && !attachmentError && !!placement)
  const openFind = useBrowserPageFindShortcuts({ ...shortcutOwner, setFindOpen })
  useBrowserPageWebviewShortcuts({
    ...shortcutOwner,
    isActiveRef,
    webviewRef,
    showBrowserZoomFeedback: zoom.showBrowserZoomFeedback,
    reloadWebviewOrRecoverGuest: reload.reloadWebviewOrRecoverGuest
  })

  const navigateToUrl = useClientHostedPageUrlSubmission({
    browserTabId: browserTab.id,
    worktreeId,
    onInitializationAction: initialization.initializationAction,
    webviewRef,
    activeLoadFailureRef: loadFailureRef,
    onUpdatePageState,
    onSetUrl,
    setAddressBarValue
  })
  const runDeferredNavigation = useEffectEvent(navigateToUrl)
  const readCurrentPage = useEffectEvent(() =>
    useAppStore
      .getState()
      .browserPagesByWorkspace[workspaceId]?.find((page) => page.id === browserTab.id)
  )
  const getAgentCursorHost = useCallback(() => webviewRef.current?.parentElement ?? null, [])
  useBrowserAgentCursor(browserTab.id, webviewRef, getAgentCursorHost)
  const fileDrop = useWorkspaceDocPageFileDrop(browserTab.id, worktreeId, pageBox.contentRef)

  const annotate = useClientHostedBrowserAnnotate(
    props,
    initialization,
    webviewRef,
    viewportContainerRef,
    hasFixedViewport ? paneRoot : null,
    pageBox.content,
    pageBox.scroller
  )
  const bindAnnotationGuest = annotate.bindGuest

  useLayoutEffect(() => {
    noteDocumentLoaded(false)
    const viewport = pageBox.contentRef.current
    if (initialization.suppressAttachment) {
      setAttachmentError(null)
      return
    }
    if (
      !viewport ||
      pageHostGeneration === null ||
      browserHostClientId === null ||
      browserHostGeneration === null
    ) {
      return
    }
    let attachment: ReturnType<typeof attachBrowserClientPageToViewport>
    try {
      attachment = attachBrowserClientPageToViewport(
        { browserPageId: browserTab.id, pageHostGeneration },
        viewport
      )
    } catch (error) {
      const code = error instanceof Error ? error.message : 'browser_client_page_unavailable'
      return wakeWhenShown(viewport, pageHostGeneration, code)
    }
    if (!attachment) {
      return wakeWhenShown(viewport, pageHostGeneration, 'browser_client_page_renderer_unavailable')
    }
    const webview = attachment.webview
    let guestAvailable = true
    let releaseGuest = (): void => attachment.detach()
    const guestLoss = watchBrowserClientPageGuestLoss({
      webview,
      webviewRef,
      browserPageId: browserTab.id,
      pageHostGeneration,
      onLost: () => {
        noteDocumentLoaded(false)
        guestAvailable = false
        releaseGuest()
        recoverLostGuest(viewport, pageHostGeneration)
      }
    })
    webviewRef.current = webview
    setAttachmentError(null)
    const countsHistoryVisit = createGuestHistoryVisitCounter()
    const receiveMetadata = (state: BrowserGuestMetadata | null): void => {
      if (!state || state.kind === 'retired') {
        guestLoss.lose('unreadable')
        return
      }
      const pending = readCurrentPage()
      if (!pending) {
        guestAvailable = false
        releaseGuest()
        return
      }
      const url = redactKagiSessionToken(state.url)
      const bump = countsHistoryVisit(state.kind, url)
      const { loading, canGoBack, canGoForward } = state
      const pageTitle =
        state.title || (url && !isBlankBrowserUrl(url) ? getBrowserDisplayTitle('', url) : url)
      const metadata = { url, title: pageTitle, loading, canGoBack, canGoForward }
      const validDocument =
        Boolean(state.url) && !state.errorPage && !state.loadError && !state.hasCertificateFailure
      const presentDocument =
        validDocument && !browserGuestPreservesRequestedDocument(webview, state.url, pending.url)
      const settledNav =
        state.kind === 'navigation' ||
        (!state.loading && (state.kind === 'stop' || state.kind === 'snapshot'))
      if (
        state.kind === 'navigation' ||
        ((state.kind === 'stop' || (state.kind === 'snapshot' && !state.loading)) && validDocument)
      ) {
        loadFailureRef.current = null
      }
      if (
        presentDocument &&
        settledNav &&
        (!isBlankBrowserUrl(state.url) || isBlankBrowserUrl(pending.url))
      ) {
        noteSettledNavigation()
        noteDocumentLoaded(true)
      } else if (
        state.loadError ||
        state.errorPage ||
        state.hasCertificateFailure ||
        !presentDocument
      ) {
        noteDocumentLoaded(false)
      }
      if (state.loadError) {
        loadFailureRef.current = state.loadError
      }
      const activeLoadFailure = loadFailureRef.current
      const observeUrl = presentDocument && !activeLoadFailure && reportsGuestUrl(state.kind)
      if (observeUrl && pending.url !== metadata.url) {
        setUrlFromGuest(browserTab.id, metadata.url, { preserveLoadError: true })
      }
      updatePageStateFromGuest(browserTab.id, {
        ...(presentDocument && !activeLoadFailure ? { title: metadata.title } : {}),
        loading,
        canGoBack,
        canGoForward,
        replacedEntry: state.kind === 'in-page' ? state.replacedEntry : undefined,
        loadError: activeLoadFailure
      })
      const current = readCurrentPage()
      if (!current) {
        return
      }
      if (observeUrl || (state.kind === 'title' && presentDocument && !activeLoadFailure)) {
        const title = getBrowserDisplayTitle(metadata.title, metadata.url)
        recordHistoryFromGuest(metadata.url, title, current.faviconUrl, { bump })
      }
      if (observeUrl && state.kind === 'snapshot') {
        chrome.showMissedFavicon()
      }
    }
    const onNavigate = (): void => setFindOpen(false)
    webview.addEventListener('did-navigate', onNavigate)
    const chrome = bindBrowserClientPageChromeListeners(webview, {
      browserPageId: browserTab.id,
      updatePageState: (pageId, updates) => updatePageStateFromGuest(pageId, updates),
      reportGuestReadFavicon: (documentUrl, faviconUrl) =>
        reportBrowserGuestReadFavicon(browserTab.id, webview, documentUrl, faviconUrl),
      dismissAddressBarSuggestions: () => dismissAddressBarSuggestionsRef.current?.(),
      applyViewportPreset: pageBox.applyOverride
    })
    const unbindAnnotationDocument = bindAnnotationGuest(webview)
    const onFailLoad = createBrowserClientPageLoadFailureHandler(webview, (loadError) => {
      noteDocumentLoaded(false)
      loadFailureRef.current = loadError
      updatePageStateFromGuest(browserTab.id, { loading: false, loadError })
    })
    webview.addEventListener('did-fail-load', onFailLoad)
    let unsubscribeMetadata = (): void => {}
    const cleanupGuest = (): void => {
      unsubscribeMetadata()
      webview.removeEventListener('did-fail-load', onFailLoad)
      webview.removeEventListener('did-navigate', onNavigate)
      chrome.unbind()
      unbindAnnotationDocument()
      guestLoss.dispose()
      attachment.detach()
    }
    releaseGuest = cleanupGuest
    const deferredUrl = consumeBrowserPageDeferredNavigation(browserTab.id)
    if (deferredUrl) {
      runDeferredNavigation(deferredUrl)
    }
    unsubscribeMetadata = subscribeBrowserGuestMetadata(browserTab.id, webview, receiveMetadata)
    if (!guestAvailable) {
      cleanupGuest()
    }
    return cleanupGuest
  }, [
    browserTab.id,
    pageBox.contentRef,
    pageBox.applyOverride,
    initialization.suppressAttachment,
    browserHostClientId,
    browserHostGeneration,
    pageHostGeneration,
    bindAnnotationGuest,
    attach.remountRevision,
    noteDocumentLoaded,
    noteSettledNavigation,
    setAttachmentError,
    wakeWhenShown,
    recoverLostGuest
  ])

  const retryLostPage = async (): Promise<void> => {
    noteReload()
    await ensureBrowserClientHostOnRuntimeContact(useAppStore.getState(), runtimeEnvironmentId)
    // Hosting again can already have brought the page back, or published a new generation on the server.
    if (!webviewRef.current) {
      await refreshWebRuntimeSessionTabsSnapshot(runtimeEnvironmentId, worktreeId, {
        acceptCurrentSnapshot: true
      })
    }
    if (!webviewRef.current) {
      reload.reloadWebviewOrRecoverGuest(false)
    }
  }

  return (
    <div
      ref={setPaneRoot}
      className="relative flex h-full min-h-0 flex-1 flex-col bg-background"
      data-browser-page-pane-id={browserTab.id}
    >
      <BrowserPageContextMenu
        browserPageId={browserTab.id}
        worktreeId={worktreeId}
        canGoBack={browserTab.canGoBack}
        canGoForward={browserTab.canGoForward}
        webviewRef={webviewRef}
        onReload={() => reload.reloadWebviewOrRecoverGuest(false)}
        remoteRoutedNetwork
      />
      <ClientHostedBrowserPageToolbar
        browserTab={browserTab}
        workspaceId={workspaceId}
        worktreeId={worktreeId}
        runtimeEnvironmentId={runtimeEnvironmentId}
        isActive={isActive}
        loading={initialization.loading}
        webviewRef={webviewRef}
        reload={reload}
        addressBarValue={addressBarValue}
        setAddressBarValue={setAddressBarValue}
        addressBarEditSession={addressBarEditSession}
        addressBarInputRef={addressBarInputRef}
        dismissAddressBarSuggestionsRef={dismissAddressBarSuggestionsRef}
        navigateToUrl={navigateToUrl}
        annotateTools={annotate.tools}
        onOpenFind={openFind}
      />
      <div {...sidePanelRoom} className={BROWSER_DEVTOOLS_DOCK_SPLIT_CLASS_NAME}>
        <div
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
          style={devToolsPageFlex === null ? undefined : { flex: devToolsPageFlex }}
          {...fileDrop}
        >
          <ClientHostedBrowserPageBox
            scrollerRef={pageBox.scrollerRef}
            contentRef={pageBox.contentRef}
            elevated={annotate.markupOverlayVisible}
          />
          <ClientHostedBrowserPageOverlays
            browserPageId={browserTab.id}
            isActive={isActive}
            containerRef={viewportContainerRef}
            webviewRef={webviewRef}
            feedbackBadgeRef={zoom.feedbackBadgeRef}
            findOpen={findOpen}
            onCloseFind={() => setFindOpen(false)}
            guestGeneration={pageHostGeneration}
          >
            {annotate.overlays}
            {initialization.showFailureOverlay ? (
              <ClientHostedBrowserLoadFailure
                browserTab={browserTab}
                isActive={isActive}
                onRetry={() => reload.runReloadTrigger('reload')}
              />
            ) : null}
            <ClientHostedBrowserPageStandIn
              unavailable={initialization.unavailable}
              showNewTab={initialization.showNewTab}
              runtimeEnvironmentId={runtimeEnvironmentId}
              worktreeId={worktreeId}
              browserPageId={browserTab.id}
              reopenUrl={browserTab.url}
              placementHostClientId={browserHostClientId}
              onRetry={retryLostPage}
              onOpenUrl={navigateToUrl}
            />
          </ClientHostedBrowserPageOverlays>
        </div>
        {devToolsPageFlex === null ? null : <BrowserDevToolsDock browserPageId={browserTab.id} />}
      </div>
    </div>
  )
}
