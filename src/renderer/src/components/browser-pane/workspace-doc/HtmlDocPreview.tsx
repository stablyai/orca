import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CollapsePresence } from '@/components/ui/collapse'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { Loader2 } from 'lucide-react'
import type {
  DocPreviewFileFailure,
  DocPreviewFileFailureReason
} from '#shared/document-preview/doc-preview-scheme'
import type { HtmlDocPreviewProps } from './html-doc-preview-props'
import { BrowserGuestAnnotateOverlays } from '@/components/browser-pane/annotate/browser-guest-annotate-overlays'
import { attachDocPreviewWebview } from './doc-preview-webview-attach'
import { setBrowserGuestVisible } from '@/lib/browser/guest/browser-guest-activity'
import { registerDocumentPreview } from '@/lib/browser/navigation/reopen-file-preview'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isBrowserPageRendererRecoveryPending } from '@/lib/browser/guest/webview-registry'
import {
  ensureDocPreviewGrant,
  releaseStaleDocPreviewGrant,
  type DocPreviewGrantHandle
} from '@/lib/browser/documents/doc-preview-grants'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import {
  createDocPreviewLocationRestore,
  resolveCommittedDocPreviewDocument
} from './doc-preview-committed-document'
import { openDocPreviewExternally, openDocPreviewSource } from './doc-preview-document-actions'
import {
  DocPreviewDirectoryAccessBanner,
  useDocPreviewDirectoryAccess
} from './doc-preview-directory-access'
import { buildDocPreviewDocumentIdentity } from './doc-preview-document-identity'
import { DocPreviewUnavailablePanel } from './doc-preview-unavailable-panel'
import type { DocPreviewBlockedRequests } from './doc-preview-network-block'
import { DocPreviewNoticeStrips } from './doc-preview-notice-strips'
import { DocPreviewToolbar } from './doc-preview-toolbar'
import { buildDocPreviewShareControl } from './doc-preview-artifact-share'
import { useDocPreviewConversionHistory } from './use-doc-preview-conversion-history'
import { useDocPreviewWebviewHistory } from './doc-preview-webview-history'
import { useDocPreviewGuestFocus } from './use-doc-preview-guest-focus'
import { useDocPreviewGuestTools } from './use-doc-preview-guest-tools'
import { useDocPreviewZoom } from './use-doc-preview-zoom'
import { useDocPreviewReload } from './use-doc-preview-reload'
import { useDocPreviewHostRecovery } from '@/lib/browser/documents/use-doc-preview-host-recovery'
import { BrowserPageFeedbackBadge } from '../assemble-chrome/feedback/browser-page-feedback-badge'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { subscribeDocPreviewExternalLinkConfirmation } from './doc-preview-external-link-confirmation'

type PreviewState = 'loading' | 'ready' | 'unavailable' | 'crashed'

const MAX_ASSET_FAILURES = 50

export function HtmlDocPreview({
  previewId,
  browserWorkspaceId,
  filePath,
  relativePath,
  worktreeId,
  worktreeRoot,
  hostLabel,
  holdsGuestFocus = false,
  isActive = true,
  chromeShortcutScope,
  runtimeEnvironmentId = null,
  externalSshTargetId = null,
  convertedFrom = null,
  convertedTo = null
}: HtmlDocPreviewProps): React.JSX.Element {
  const confirm = useConfirmationDialog()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const isActiveRef = useRef(isActive)
  const reloadRef = useRef<(() => void) | null>(null)
  const [state, setState] = useState<PreviewState>('loading')
  const [documentGeneration, setDocumentGeneration] = useState(0)
  const [failureReason, setFailureReason] = useState<DocPreviewFileFailureReason | null>(null)
  const [assetFailures, setAssetFailures] = useState<DocPreviewFileFailure[]>([])
  const [downloadBlocked, setDownloadBlocked] = useState(false)
  const [blockedRequests, setBlockedRequests] = useState<DocPreviewBlockedRequests | null>(null)
  const [committedUrl, setCommittedUrl] = useState('')
  const [grant, setGrant] = useState<DocPreviewGrantHandle | null>(null)
  const grantId = grant?.grantId ?? null
  const {
    requests: accessRequests,
    busy: accessRequestBusy,
    offer: offerDirectoryAccess,
    reset: resetDirectoryAccess,
    dismiss: dismissDirectoryAccess,
    allow: allowDirectoryAccess
  } = useDocPreviewDirectoryAccess({ grantId, reloadRef })

  const history = useDocPreviewWebviewHistory(webviewRef)
  const { sync: syncHistory, reset: resetHistory } = history
  const historyWithConversionCrossings = useDocPreviewConversionHistory({
    previewId,
    history,
    convertedFrom,
    convertedTo
  })

  const identity = useMemo(
    () => buildDocPreviewDocumentIdentity({ filePath, worktreeRoot, hostLabel }),
    [filePath, hostLabel, worktreeRoot]
  )
  // A renderer crash leaves the grant, its allowed folders and the history valid.
  const needsFreshGrant = state === 'unavailable' || failureReason !== null
  const isUnavailable = needsFreshGrant || state === 'crashed'
  const previewDocument = useMemo(
    () => ({ filePath, relativePath, worktreeId, runtimeEnvironmentId, externalSshTargetId }),
    [externalSshTargetId, filePath, relativePath, runtimeEnvironmentId, worktreeId]
  )
  const recovery = useDocPreviewHostRecovery(previewId, previewDocument, {
    worktreeRoot,
    isActive,
    grant,
    state,
    failureReason
  })
  const { documentKey, grantRequest, grantRequestKey, awaitingHost, loadTrigger } = recovery
  const { bumpRemint, ref: recoveryRef } = recovery
  const { handleReload, handleHardReload } = useDocPreviewReload({
    previewId,
    failed: needsFreshGrant || grant === null,
    reloadRef,
    onHardReload: recovery.triggerManualRemint
  })

  const readPreview = useLatestHandler(() => ({
    webview: webviewRef.current,
    entryUrl: grant?.url,
    currentUrl: history.currentUrl,
    reload: handleReload,
    ready: state === 'ready' && !needsFreshGrant,
    failed: needsFreshGrant && isActive
  }))
  useLayoutEffect(() => registerDocumentPreview(previewId, readPreview), [previewId, readPreview])

  const guestTools = useDocPreviewGuestTools({
    documentGeneration,
    previewId,
    browserWorkspaceId,
    worktreeId,
    grantId,
    webviewRef,
    containerRef,
    isActive,
    chromeShortcutScope,
    toolsReady: state === 'ready' && !isUnavailable
  })
  const { handleAnnotationViewportMessage, resetBrowserOverlayViewport } = guestTools
  const toolsActive = guestTools.toolSwitch.activeTool !== null
  useLayoutEffect(() => {
    const reactivated = isActive && !isActiveRef.current
    isActiveRef.current = isActive
    setBrowserGuestVisible(previewId, isActive, toolsActive)
    const rendererLost = isBrowserPageRendererRecoveryPending(previewId)
    if (reactivated && needsFreshGrant) {
      handleHardReload()
    } else if (reactivated && (rendererLost || webviewRef.current?.isConnected === false)) {
      bumpRemint()
    }
  }, [bumpRemint, handleHardReload, isActive, needsFreshGrant, previewId, toolsActive])

  useEffect(() => {
    let disposed = false
    let detach: (() => void) | undefined
    let unsubscribeExternalLinks: (() => void) | undefined
    let loadFailed = false
    const rec = recoveryRef.current
    setState('loading')
    setFailureReason(null)
    setAssetFailures([])
    resetDirectoryAccess()
    setDownloadBlocked(false)
    setBlockedRequests(null)
    setGrant(null)
    resetHistory()
    releaseStaleDocPreviewGrant(previewId, grantRequestKey)
    const locationRestore = createDocPreviewLocationRestore((entryUrl) => {
      if (!disposed && webviewRef.current) {
        loadFailed = false
        resetDirectoryAccess()
        setState('loading')
        webviewRef.current.setAttribute('src', entryUrl)
      }
    })
    if (rec.waitIfNeeded(awaitingHost, grantRequest)) {
      return
    }
    if (!grantRequest) {
      rec.failLoad(documentKey, setState)
      return
    }
    const onLoadStarted = (url: string, entryUrl: string): void => {
      locationRestore.onLoadStarted(url, entryUrl)
      rec.noteNavigationStart(grantRequest, url, entryUrl)
      setDocumentGeneration((generation) => generation + 1)
      resetBrowserOverlayViewport()
      loadFailed = false
      setFailureReason(null)
      setAssetFailures([])
      setDownloadBlocked(false)
      setState('loading')
    }
    const onLoadStopped = (): void => {
      if (locationRestore.shouldIgnoreLoadStop()) {
        return
      }
      // Why sync here too: a navigation's history entry is only committed once loading settles.
      syncHistory()
      if (!loadFailed) {
        locationRestore.onLoadSettled()
        loadFailed = rec.handleLoadStopped(documentKey, setState, setFailureReason)
      }
    }
    const onLoadFailed = (event: Electron.DidFailLoadEvent): void => {
      if (!event.isMainFrame || event.errorCode === -3 || locationRestore.onLoadFailed()) {
        return
      }
      loadFailed = true
      rec.failLoad(documentKey, setState)
    }
    const onRenderProcessGone = (): void => {
      loadFailed = true
      rec.clearPending(documentKey)
      setState((current) => (current === 'unavailable' ? current : 'crashed'))
    }
    const { passive } = rec.beginMint(grantRequest)
    // Subscribe before minting: entry failures arrive out-of-band while the guest paints the error body as text.
    let boundGrantId: string | null = null
    const unsubscribeFailure = window.api.docPreview?.onLoadFailure?.((payload) => {
      if (disposed || payload.grantId !== boundGrantId) {
        return
      }
      // A blocked download is a policy response without a file path, not a document-load failure.
      if (payload.reason === 'download-blocked') {
        setDownloadBlocked(true)
        return
      }
      if (payload.reason === 'network-blocked') {
        setBlockedRequests(payload)
        return
      }
      if (locationRestore.onLoadFailure(payload)) {
        return
      }
      if (payload.reason === 'authorization-required') {
        offerDirectoryAccess(payload)
        return
      }
      if (payload.relativePath === grantRequest.entryRelativePath) {
        loadFailed = true
        setFailureReason(payload.reason)
        rec.settle('fail', documentKey)
        return
      }
      setAssetFailures((current) =>
        current.length >= MAX_ASSET_FAILURES ||
        current.some((failure) => failure.relativePath === payload.relativePath)
          ? current
          : [...current, payload]
      )
    })
    void ensureDocPreviewGrant(previewId, grantRequest, { passive, requestKey: grantRequestKey })
      .then((handle) => {
        boundGrantId = handle.grantId
        if (disposed || !containerRef.current) {
          return
        }
        const initialUrl = locationRestore.beginAttach(handle)
        unsubscribeExternalLinks = subscribeDocPreviewExternalLinkConfirmation(confirm, {
          grantId: handle.grantId,
          owner: handle.location.owner,
          worktreeId,
          browserWorkspaceId
        })
        const attached = attachDocPreviewWebview({
          previewId,
          container: containerRef.current,
          url: initialUrl,
          ariaLabel: translate(
            'auto.components.editor.HtmlDocPreview.previewAriaLabel',
            'HTML preview'
          ),
          onLoadStarted: (url) => onLoadStarted(url, handle.url),
          onLoadStopped,
          onLoadFailed,
          onRenderProcessGone,
          onNavigated: syncHistory,
          onDocumentCommitted: (event) => {
            appStoreActions.invalidateBrowserPageAnnotationGeometry(previewId)
            setBlockedRequests(null)
            if (locationRestore.onDocumentCommitted(event.url)) {
              setCommittedUrl(event.url)
            }
          },
          onInPageNavigated: (event) => locationRestore.onInPageNavigated(event.url),
          onMainFrameHttpStatus: (code, url) => {
            rec.noteHttpStatus(code, url, handle.url)
            locationRestore.onMainFrameHttpStatus(code, url)
          },
          onViewportMessage: handleAnnotationViewportMessage,
          onTitleUpdated: (event) => {
            appStoreActions.updateBrowserPageState(previewId, { title: event.title })
            // A rename only — the mount already recorded this document's visit.
            appStoreActions.recordWorkspaceDocVisit(
              { kind: 'workspace-doc', worktreeId, filePath },
              event.title,
              { bump: false }
            )
          }
        })
        detach = attached.detach
        reloadRef.current = () => rec.reloadWithContact(grantRequest, attached.reload)
        webviewRef.current = attached.webview
        setBrowserGuestVisible(previewId, isActiveRef.current)
        // Main binds the grant on first commit; tools need the attached guest pointed at it.
        setGrant(handle)
      })
      .catch(() => {
        if (!disposed) {
          rec.failLoad(documentKey, setState)
        }
      })

    return () => {
      disposed = true
      reloadRef.current = null
      webviewRef.current = null
      unsubscribeFailure?.()
      unsubscribeExternalLinks?.()
      detach?.()
    }
  }, [
    awaitingHost,
    browserWorkspaceId,
    confirm,
    documentKey,
    filePath,
    grantRequest,
    grantRequestKey,
    loadTrigger,
    offerDirectoryAccess,
    previewId,
    recoveryRef,
    resetDirectoryAccess,
    handleAnnotationViewportMessage,
    resetBrowserOverlayViewport,
    resetHistory,
    syncHistory,
    worktreeId
  ])

  // Record one visit per document mount; re-minting on hard reload is not a new visit.
  useEffect(() => {
    appStoreActions.recordWorkspaceDocVisit({ kind: 'workspace-doc', worktreeId, filePath }, null)
  }, [filePath, worktreeId])

  useDocPreviewGuestFocus({
    webviewRef,
    holdsGuestFocus,
    ready: state === 'ready',
    previewId,
    remintCount: recovery.remintCount
  })
  const feedbackBadgeRef = useDocPreviewZoom({ previewId, isActive, isActiveRef, webviewRef })

  const currentDocument = useMemo(
    () =>
      // A failed entry load is never committed, so committedUrl still names the page before it.
      needsFreshGrant
        ? previewDocument
        : resolveCommittedDocPreviewDocument(previewDocument, grant, committedUrl),
    [needsFreshGrant, previewDocument, grant, committedUrl]
  )
  const handleOpenSource = (): void => openDocPreviewSource(currentDocument)
  const handleOpenExternally = (): void => openDocPreviewExternally(currentDocument)

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-editor-surface"
      data-browser-page-viewport-id={previewId}
      data-browser-annotate-page={previewId}
    >
      <DocPreviewToolbar
        identity={identity}
        previewId={previewId}
        worktreeId={worktreeId}
        history={historyWithConversionCrossings}
        onReload={handleReload}
        onHardReload={handleHardReload}
        onCopyPath={() =>
          void copyPathText(
            formatClipboardFilePath(
              currentDocument.filePath,
              getOpenFileRevealOwner(useAppStore.getState(), currentDocument)
            )
          )
        }
        onCopyRelativePath={() => void copyPathText(currentDocument.relativePath)}
        onOpenSource={handleOpenSource}
        onOpenExternally={handleOpenExternally}
        elementTools={guestTools.elementTools}
        markupActive={guestTools.markup.isActive}
        onToggleMarkup={() => guestTools.toolSwitch.toggleTool('draw')}
        // Nothing has painted yet on a loading or failed preview, so there is nothing to draw on.
        markupDisabled={isUnavailable || state !== 'ready' || guestTools.grab.state !== 'idle'}
        shareControl={buildDocPreviewShareControl(filePath, grant?.location ?? null)}
      />
      {isUnavailable ? null : (
        <RecoverableRenderErrorBoundary
          boundaryId="doc-preview.notices"
          surface="overlay"
          compact
          resetKey={grantId}
        >
          <DocPreviewNoticeStrips
            downloadBlocked={downloadBlocked}
            assetFailures={assetFailures}
            blockedRequests={blockedRequests}
            onOpenExternally={handleOpenExternally}
          />
        </RecoverableRenderErrorBoundary>
      )}
      {!isUnavailable && (
        <RecoverableRenderErrorBoundary
          boundaryId="doc-preview.directory-access"
          surface="overlay"
          compact
          resetKey={grantId}
        >
          <CollapsePresence
            key={grantId}
            className="shrink-0"
            value={accessRequests.length ? accessRequests : null}
          >
            {(requests) => (
              <DocPreviewDirectoryAccessBanner
                requests={requests}
                busy={accessRequestBusy}
                worktreeRoot={grant?.location.requestBase ?? worktreeRoot}
                onDismiss={dismissDirectoryAccess}
                onAllow={allowDirectoryAccess}
              />
            )}
          </CollapsePresence>
        </RecoverableRenderErrorBoundary>
      )}
      <div className="relative flex min-h-0 flex-1 overflow-hidden" ref={containerRef}>
        <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
        <BrowserGuestAnnotateOverlays
          markup={guestTools.markup}
          grab={guestTools.grab}
          annotationSend={guestTools.annotationSend}
          grabAnnotations={guestTools.grabAnnotations}
          containerRef={containerRef}
          guestSurfaceRef={webviewRef}
          browserOverlayViewport={guestTools.browserOverlayViewport}
          worktreeId={worktreeId}
          currentUrl={history.currentUrl}
          toolSwitch={guestTools.toolSwitch}
          canPickElements={state === 'ready' && !isUnavailable}
          showPaletteKeyHints
          isActive={isActive}
        />
        {state === 'loading' && failureReason === null ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-editor-surface">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : null}
        {isUnavailable ? (
          <DocPreviewUnavailablePanel
            failureReason={failureReason}
            onOpenSource={handleOpenSource}
          />
        ) : null}
      </div>
    </div>
  )
}
