import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type {
  DocPreviewFileFailure,
  DocPreviewFileFailureReason
} from '../../../../../shared/document-preview/doc-preview-scheme'
import type { HtmlDocPreviewProps } from './html-doc-preview-props'
import { BrowserGuestAnnotateOverlays } from '@/components/browser-pane/annotate/browser-guest-annotate-overlays'
import {
  appendDocPreviewAssetFailure,
  attachDocPreviewWebview,
  createDocPreviewNavigationHandlers,
  subscribeDocPreviewLoadFailures
} from './doc-preview-webview-attach'
import { setBrowserGuestVisible } from '@/lib/browser/guest/browser-guest-activity'
import { isBrowserPageRendererRecoveryPending } from '@/lib/browser/guest/webview-registry'
import {
  ensureDocPreviewGrant,
  type DocPreviewGrantHandle
} from '@/lib/browser/documents/doc-preview-grants'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { resolveCommittedDocPreviewDocument } from './doc-preview-committed-document'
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
import {
  INITIAL_DOC_PREVIEW_REMINT,
  type DocPreviewRemintState
} from '@/lib/browser/documents/doc-preview-host-readiness'
import { useDocPreviewHostRecovery } from '@/lib/browser/documents/use-doc-preview-host-recovery'
import { BrowserPageFeedbackBadge } from '../assemble-chrome/feedback/browser-page-feedback-badge'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { subscribeDocPreviewExternalLinkConfirmation } from './doc-preview-external-link-confirmation'

type PreviewState = 'loading' | 'ready' | 'unavailable' | 'crashed'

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
  const [remint, setRemint] = useState<DocPreviewRemintState>(INITIAL_DOC_PREVIEW_REMINT)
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
  const manualTargetKey = `${worktreeId}\0${filePath}\0${worktreeRoot ?? ''}\0${runtimeEnvironmentId ?? ''}`
  const { handleReload, handleHardReload, handleAutoHardReload } = useDocPreviewReload({
    previewId,
    failed: needsFreshGrant || grant === null,
    reloadRef,
    manualTargetKey,
    setRemint
  })
  const previewDocument = useMemo(
    () => ({ filePath, relativePath, worktreeId, runtimeEnvironmentId, externalSshTargetId }),
    [externalSshTargetId, filePath, relativePath, runtimeEnvironmentId, worktreeId]
  )
  const { documentKey, grantRequest, grantRequestKey, awaitingHost, waitCheckCount, recoveryRef } =
    useDocPreviewHostRecovery({
      document: previewDocument,
      worktreeRoot,
      isActive,
      grant,
      state,
      failureReason,
      remint,
      manualTargetKey,
      handleAutoHardReload
    })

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
      setRemint((current) => ({ count: current.count + 1, source: 'initial', targetKey: null }))
    }
  }, [handleHardReload, isActive, needsFreshGrant, previewId, toolsActive])

  useEffect(() => {
    let disposed = false
    let detach: (() => void) | undefined
    let unsubscribeExternalLinks: (() => void) | undefined
    const failLoad = (): void => {
      setState('unavailable')
      recoveryRef.current.settle('fail', documentKey)
    }

    setState('loading')
    setFailureReason(null)
    setAssetFailures([])
    resetDirectoryAccess()
    setDownloadBlocked(false)
    setBlockedRequests(null)
    setGrant(null)
    resetHistory()
    if (awaitingHost || recoveryRef.current.shouldWaitForHost(grantRequest)) {
      recoveryRef.current.beginHostWait(grantRequest)
      return
    }
    const request = grantRequest
    if (!request) {
      failLoad()
      return
    }
    const nav = createDocPreviewNavigationHandlers({
      syncHistory,
      onSubsequentNavigationStart: () => recoveryRef.current.snapshotContact(request),
      onResetNavigationState: () => {
        setDocumentGeneration((generation) => generation + 1)
        resetBrowserOverlayViewport()
        setFailureReason(null)
        setAssetFailures([])
        setDownloadBlocked(false)
        setState('loading')
      },
      onReady: (settleOk) => {
        setState('ready')
        if (settleOk) {
          recoveryRef.current.settle('ok', documentKey)
        }
      },
      onFail: failLoad,
      onEntryFailure: (reason) => {
        setFailureReason(reason)
        recoveryRef.current.settle('fail', documentKey)
      },
      onCrashed: () => {
        recoveryRef.current.clearPending(documentKey)
        setState((current) => (current === 'unavailable' ? current : 'crashed'))
      }
    })
    const { passive } = recoveryRef.current.beginMint(request)
    // Subscribe before minting: entry failures arrive out-of-band while the guest paints the error body as text.
    let boundGrantId: string | null = null
    const unsubscribeFailure = subscribeDocPreviewLoadFailures({
      isDisposed: () => disposed,
      getBoundGrantId: () => boundGrantId,
      entryRelativePath: request.entryRelativePath,
      onDownloadBlocked: () => setDownloadBlocked(true),
      onNetworkBlocked: setBlockedRequests,
      onAuthorizationRequired: offerDirectoryAccess,
      onEntryFailure: nav.markEntryFailure,
      onAssetFailure: (payload) =>
        setAssetFailures((current) => appendDocPreviewAssetFailure(current, payload))
    })
    void ensureDocPreviewGrant(previewId, request, {
      passive,
      requestKey: grantRequestKey ?? undefined
    })
      .then((handle) => {
        boundGrantId = handle.grantId
        if (disposed || !containerRef.current) {
          return
        }
        unsubscribeExternalLinks = subscribeDocPreviewExternalLinkConfirmation(confirm, {
          grantId: handle.grantId,
          owner: handle.location.owner,
          worktreeId,
          browserWorkspaceId
        })
        const attached = attachDocPreviewWebview({
          previewId,
          container: containerRef.current,
          url: handle.url,
          ariaLabel: translate(
            'auto.components.editor.HtmlDocPreview.previewAriaLabel',
            'HTML preview'
          ),
          onLoadStarted: nav.onLoadStarted,
          onLoadStopped: nav.onLoadStopped,
          onLoadFailed: nav.onLoadFailed,
          onRenderProcessGone: nav.onRenderProcessGone,
          onNavigated: syncHistory,
          onDocumentCommitted: (event) => {
            setBlockedRequests(null)
            setCommittedUrl(event.url)
          },
          onMainFrameHttpStatus: nav.onMainFrameHttpStatus,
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
        reloadRef.current = () => {
          recoveryRef.current.snapshotContact(request)
          attached.reload()
        }
        webviewRef.current = attached.webview
        setBrowserGuestVisible(previewId, isActiveRef.current)
        // Main binds the grant on first commit; tools need the attached guest pointed at it.
        setGrant(handle)
      })
      .catch(() => {
        if (!disposed) {
          failLoad()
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
    offerDirectoryAccess,
    previewId,
    recoveryRef,
    remint.count,
    resetDirectoryAccess,
    handleAnnotationViewportMessage,
    resetBrowserOverlayViewport,
    resetHistory,
    syncHistory,
    waitCheckCount,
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
    remintCount: remint.count
  })
  const feedbackBadgeRef = useDocPreviewZoom({ previewId, isActive, isActiveRef, webviewRef })

  const handleOpenSource = (): void => openDocPreviewSource(previewDocument)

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
              identity.absolutePath,
              getOpenFileRevealOwner(useAppStore.getState(), previewDocument)
            )
          )
        }
        onCopyRelativePath={() => void copyPathText(relativePath)}
        onOpenSource={handleOpenSource}
        onOpenExternally={() => openDocPreviewExternally(previewDocument)}
        elementTools={guestTools.elementTools}
        markupActive={guestTools.markup.isActive}
        onToggleMarkup={() => guestTools.toolSwitch.toggleTool('draw')}
        // Nothing has painted yet on a loading or failed preview, so there is nothing to draw on.
        markupDisabled={isUnavailable || state !== 'ready' || guestTools.grab.state !== 'idle'}
        shareControl={buildDocPreviewShareControl(filePath, grant?.location ?? null)}
      />
      {isUnavailable ? null : (
        <DocPreviewNoticeStrips
          downloadBlocked={downloadBlocked}
          assetFailures={assetFailures}
          blockedRequests={blockedRequests}
          onOpenExternally={() =>
            openDocPreviewExternally(
              resolveCommittedDocPreviewDocument(previewDocument, grant, committedUrl)
            )
          }
        />
      )}
      {accessRequests.length > 0 && !isUnavailable ? (
        <DocPreviewDirectoryAccessBanner
          requests={accessRequests}
          busy={accessRequestBusy}
          worktreeRoot={grant?.location.requestBase ?? worktreeRoot}
          onDismiss={dismissDirectoryAccess}
          onAllow={allowDirectoryAccess}
        />
      ) : null}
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
