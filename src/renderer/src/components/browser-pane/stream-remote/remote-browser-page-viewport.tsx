import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { Globe, Loader2 } from 'lucide-react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  ComposingKeyboardProxy,
  recordComposingKeyboardProxyAnchor
} from '@/lib/text-input/ime/composing-keyboard-proxy'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import type {
  BrowserCertificateFailure,
  BrowserCertificateProceedResult,
  BrowserPage as BrowserPageState
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import { resolveRemoteFailureExternalUrl } from '../../../../../shared/browser/navigation/browser-url'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastPointer } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  getRemoteBrowserFrameCursor,
  getRemoteBrowserFrameStyle
} from './remote-browser-frame-style'
import { RemoteBrowserLinkStatusBubble } from './remote-browser-link-status-bubble'
import BrowserFind from '../assemble-chrome/find/BrowserFind'
import type { RemoteBrowserPageFind } from './use-remote-browser-page-find'
import { BrowserLoadFailureOverlay } from '../navigate/browser-load-failure-overlay'
import { ReopenBrowserPageOnServerButton } from '../navigate/reopen-on-server/ReopenBrowserPageOnServerButton'
import { resolveActiveBrowserLoadFailure } from '../navigate/browser-load-failure-for-url'
import { BrowserNewTabPage } from '../new-tab/BrowserNewTabPage'
import {
  shouldShowRemoteBrowserNewTabPage,
  useRemoteBrowserPendingInitialOpen
} from './remote-browser-initial-open'
import {
  canReconnectRemoteBrowserStream,
  type RemoteBrowserStreamStatus
} from './remote-browser-stream-status'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'
import { SandboxOnlyBrowserPageState } from './sandbox-only-browser-page-state'
import { useSandboxOnlyBrowserPage } from './use-sandbox-only-browser-page'
import type { RemoteBrowserKeyboardProxyHandlers } from './remote-browser-page-input-params'
import { useWorkspaceDocPageFileDrop } from '../navigate/browser-page-workspace-file-drop'
import {
  BrowserPageFeedbackBadge,
  type BrowserPageFeedbackBadgeHandle
} from '../assemble-chrome/feedback/browser-page-feedback-badge'
import { useBrowserAgentCursor } from '../agent-cursor/use-browser-agent-cursor'
import { RemoteBrowserPageDriverOverlay } from './remote-browser-page-driver-overlay'
import type { RemoteBrowserPageDriver } from './use-remote-browser-stream-viewer-state'

export function RemoteBrowserPageViewport({
  remoteViewportRef,
  attachFileDrop,
  imageRef,
  keyboardProxyRef,
  attachKeyboardProxy,
  feedbackBadgeRef,
  find,
  hasFrame,
  streamFrameUrlRef,
  frameLayoutMetadata,
  pagePointer,
  pageDriver,
  busy,
  markupActive,
  onMarkupPortalContainerChange,
  browserTab,
  remoteError,
  streamStatus,
  certificateFailure,
  remotePageHandle,
  activeRuntimeEnvironmentId,
  worktreeId,
  runtimeWorktree,
  runtimeTarget,
  isActive,
  onGoto,
  onNavigateToUrl,
  onReconnect,
  onBeforeProceedCertificate,
  handleRemotePointerDown,
  handleRemotePointerUp,
  handleRemoteContextMenu,
  keyboardProxyHandlers,
  handleRemotePointerMove,
  annotateOverlays
}: {
  remoteViewportRef: React.RefObject<HTMLDivElement | null>
  /** Sets remoteViewportRef too; takes files dragged in from this computer. */
  attachFileDrop: (root: HTMLElement | null) => void
  imageRef: React.RefObject<HTMLImageElement | null>
  /** Holds the page's keyboard focus, so host input methods compose. */
  keyboardProxyRef: React.RefObject<HTMLTextAreaElement | null>
  /** Sets keyboardProxyRef and attaches the native beforeinput listener when the proxy mounts. */
  attachKeyboardProxy: (node: HTMLTextAreaElement | null) => void
  feedbackBadgeRef: React.RefObject<BrowserPageFeedbackBadgeHandle | null>
  find: RemoteBrowserPageFind
  hasFrame: boolean
  streamFrameUrlRef: React.RefObject<string | null>
  frameLayoutMetadata: Pick<BrowserScreencastFrameMetadata, 'deviceWidth' | 'deviceHeight'> | null
  /** The host page's cursor and hovered link; null from hosts that don't report them. */
  pagePointer: BrowserScreencastPointer | null
  /** Who drives the page on its host; null from hosts that don't report it. */
  pageDriver: RemoteBrowserPageDriver | null
  busy: boolean
  markupActive: boolean
  onMarkupPortalContainerChange: (container: HTMLDivElement | null) => void
  browserTab: BrowserPageState
  remoteError: string | null
  streamStatus: RemoteBrowserStreamStatus
  certificateFailure: BrowserCertificateFailure | null
  remotePageHandle: RemoteBrowserPageHandle | null
  activeRuntimeEnvironmentId: string
  worktreeId: string
  runtimeWorktree: string
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  isActive: boolean
  onGoto: (url: string) => Promise<void>
  /** The address bar's submit path, which also parks a URL typed before the host page exists. */
  onNavigateToUrl: (url: string) => void
  onReconnect: () => void
  onBeforeProceedCertificate: () => void
  handleRemotePointerDown: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerUp: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemoteContextMenu: (event: React.MouseEvent<HTMLImageElement>) => void
  keyboardProxyHandlers: RemoteBrowserKeyboardProxyHandlers
  /** Takes pointer leaves too, which move the page's pointer off it. */
  handleRemotePointerMove: (event: React.PointerEvent<HTMLImageElement>) => void
  annotateOverlays: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  // Why: runtimes predating browser.certificate-trust.v1 can't honor a proceed request, so hide "Proceed Anyway" until support is advertised.
  const remoteCertificateTrustSupported = useRuntimeEnvironmentCapability(
    certificateFailure?.challengeId ? remotePageHandle?.environmentId : null,
    BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY
  )
  const getAgentCursorHost = useCallback(() => remoteViewportRef.current, [remoteViewportRef])
  useBrowserAgentCursor(browserTab.id, imageRef, getAgentCursorHost)
  const fileDrop = useWorkspaceDocPageFileDrop(browserTab.id, worktreeId, remoteViewportRef)

  // Transfer viewport focus to the first frame's keyboard proxy, which owns remote key input.
  useEffect(() => {
    if (!hasFrame || document.activeElement !== remoteViewportRef.current) {
      return
    }
    keyboardProxyRef.current?.focus({ preventScroll: true })
  }, [hasFrame, keyboardProxyRef, remoteViewportRef])

  // Paint the latest blob URL synchronously on mount; steady frames update img.src imperatively.
  useLayoutEffect(() => {
    const node = imageRef.current
    if (hasFrame && node && streamFrameUrlRef.current && node.src !== streamFrameUrlRef.current) {
      node.src = streamFrameUrlRef.current
    }
  }, [hasFrame, imageRef, streamFrameUrlRef])

  const hasViewportPreset = Boolean(browserTab.viewportPresetId)
  const remoteFrameStyle = useMemo(
    () => getRemoteBrowserFrameStyle(frameLayoutMetadata, hasViewportPreset),
    [frameLayoutMetadata, hasViewportPreset]
  )
  const pageCursor = pagePointer?.cursor
  const remoteImageStyle = useMemo(
    () => ({ ...remoteFrameStyle, cursor: getRemoteBrowserFrameCursor(pageCursor) }),
    [pageCursor, remoteFrameStyle]
  )
  // Why: hosts clear the error when a re-attempt starts; hold it until this pane's command settles.
  const [standingFailure, setStandingFailure] = useState(browserTab.loadError)
  if (
    browserTab.loadError !== standingFailure &&
    (browserTab.loadError || (!browserTab.loading && !busy))
  ) {
    setStandingFailure(browserTab.loadError)
  }
  const loadError =
    browserTab.loadError ?? resolveActiveBrowserLoadFailure(standingFailure, browserTab.url)
  const remoteFailureUrl = loadError?.validatedUrl ?? browserTab.url
  const remoteFailureExternalUrl = resolveRemoteFailureExternalUrl(remoteFailureUrl)
  const showRemoteFailureOverlay = Boolean(loadError) && !isBlankBrowserUrl(remoteFailureUrl)
  const sandboxOnly = useSandboxOnlyBrowserPage({
    pageId: browserTab.id,
    url: browserTab.url,
    runtimeEnvironmentId: activeRuntimeEnvironmentId,
    worktreeId
  })

  const pendingInitialOpen = useRemoteBrowserPendingInitialOpen(browserTab.id)
  // Orca Cloud: no stream exists, so its placeholder and "does not support streaming" notice would mislead.
  if (sandboxOnly.screencastSupported === false) {
    return (
      <div
        ref={remoteViewportRef}
        tabIndex={-1}
        className="relative flex min-h-0 flex-1 flex-col bg-background"
      >
        <SandboxOnlyBrowserPageState
          url={browserTab.url}
          opening={sandboxOnly.opening}
          error={sandboxOnly.error}
          onOpenOnThisComputer={sandboxOnly.openOnThisComputer}
        />
      </div>
    )
  }
  const phoneDriven = pageDriver?.driver.kind === 'mobile'
  const showNewTabPage = shouldShowRemoteBrowserNewTabPage(
    isBlankBrowserUrl(browserTab.url),
    pendingInitialOpen
  )

  return (
    <div
      ref={attachFileDrop}
      tabIndex={-1}
      data-browser-page-mouse-history=""
      // Why a size container: the frame letterboxes itself in cq units of this pane.
      className={cn(
        '@container-size relative min-h-0 flex-1 overflow-hidden bg-background',
        // The phone has the page; only the overlay's Take back stays clickable.
        phoneDriven && 'pointer-events-none'
      )}
      onPointerDownCapture={recordComposingKeyboardProxyAnchor}
      {...fileDrop}
    >
      {pageDriver ? (
        <RemoteBrowserPageDriverOverlay pageDriver={pageDriver} runtimeTarget={runtimeTarget} />
      ) : null}
      <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
      <BrowserFind
        browserPageId={browserTab.id}
        isOpen={find.findOpen}
        onClose={find.closeFind}
        webviewRef={find.findTargetRef}
      />
      {hasFrame ? (
        <>
          <img
            data-testid="remote-browser-frame"
            ref={imageRef}
            alt=""
            tabIndex={0}
            // Keys and paste reach the page through the proxy, so the phone's lock and Draw take its focus too.
            inert={phoneDriven || markupActive}
            style={remoteImageStyle}
            className="absolute top-0 left-0 max-w-none bg-white outline-none"
            onPointerDown={handleRemotePointerDown}
            onPointerMove={handleRemotePointerMove}
            onPointerLeave={handleRemotePointerMove}
            onPointerCancel={handleRemotePointerMove}
            onPointerUp={handleRemotePointerUp}
            onContextMenu={handleRemoteContextMenu}
            // Keyboard focus belongs to the proxy, so a Tab or a focus call on the frame lands there.
            onFocus={() => keyboardProxyRef.current?.focus({ preventScroll: true })}
            draggable={false}
          />
          <ComposingKeyboardProxy
            ref={attachKeyboardProxy}
            data-browser-keyboard-proxy=""
            inert={phoneDriven || markupActive}
            aria-label={t('auto.components.browser.pane.BrowserPane.572046436a', 'Remote browser')}
            onKeyDown={(event) => {
              // An Escape that cancels a composition belongs to the input method.
              if (!isImeOwnedKeyboardEvent(event)) {
                find.closeFindOnPageEscape(event)
              }
              keyboardProxyHandlers.onKeyDown(event)
            }}
            onKeyUp={keyboardProxyHandlers.onKeyUp}
            onBlur={keyboardProxyHandlers.onBlur}
            onPaste={keyboardProxyHandlers.onPaste}
            onCompositionEnd={keyboardProxyHandlers.onText}
            onInput={keyboardProxyHandlers.onText}
          />
        </>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center">
          <div className="flex max-w-sm flex-col items-center gap-2">
            {busy ? (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            ) : (
              <Globe className="size-5 text-muted-foreground" />
            )}
            <div className="text-sm font-medium text-foreground">
              {busy
                ? t('auto.components.browser.pane.BrowserPane.b313a7275b', 'Opening remote browser')
                : t('auto.components.browser.pane.BrowserPane.572046436a', 'Remote browser')}
            </div>
            <div className="text-xs leading-5 text-muted-foreground">
              {t(
                'auto.components.browser.pane.BrowserPane.bbe8f15e83',
                'This pane is rendered from the active runtime server.'
              )}
            </div>
          </div>
        </div>
      )}
      {/* Why the frame's own box: markup draws over the letterboxed page, not the whole pane. */}
      <div
        ref={onMarkupPortalContainerChange}
        className={cn(
          'absolute top-0 left-0',
          markupActive ? 'pointer-events-auto' : 'pointer-events-none'
        )}
        style={remoteFrameStyle}
      />
      {showNewTabPage ? (
        <BrowserNewTabPage worktreeId={worktreeId} onOpenUrl={onNavigateToUrl} />
      ) : null}
      {annotateOverlays}
      <RemoteBrowserLinkStatusBubble
        browserPageId={browserTab.id}
        targetUrl={pagePointer?.targetUrl ?? ''}
        viewportRef={remoteViewportRef}
      />
      {showRemoteFailureOverlay && loadError ? (
        <BrowserLoadFailureOverlay
          loadError={loadError}
          externalUrl={remoteFailureExternalUrl}
          // Why: reloading the server's error page only refreshes it; re-attempt the URL that failed.
          onRetry={() => onGoto(remoteFailureUrl)}
          autoRetry={{
            active: isActive,
            loading: browserTab.loading
          }}
          onOpenExternal={(url) => void window.api.shell.openUrl(url)}
          certificateFailure={remoteCertificateTrustSupported ? certificateFailure : null}
          expectedBrowserPageId={
            remotePageHandle?.environmentId === activeRuntimeEnvironmentId
              ? remotePageHandle.remotePageId
              : null
          }
          onProceedCertificate={async (challengeId) => {
            const target = runtimeTarget()
            if (
              !target ||
              remotePageHandle?.environmentId !== target.environmentId ||
              remotePageHandle.remotePageId !== certificateFailure?.browserPageId
            ) {
              return { ok: false, reason: 'missing' }
            }
            onBeforeProceedCertificate()
            return callRuntimeRpc<BrowserCertificateProceedResult>(
              target,
              'browser.certificate.proceed',
              {
                worktree: runtimeWorktree,
                page: remotePageHandle.remotePageId,
                challengeId
              },
              { timeoutMs: 15_000, suppressFeatureInteraction: true }
            )
          }}
        />
      ) : null}
      {/* Render the toast for Reconnect even when a host failure supplies no message; the control lives inside it. */}
      {remoteError || canReconnectRemoteBrowserStream(streamStatus) ? (
        <div
          data-testid="remote-browser-stream-error"
          role="status"
          aria-live="polite"
          // Keep Reconnect above the z-20 load-failure sheet so it remains clickable.
          className="absolute bottom-4 left-1/2 z-30 flex max-w-md -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        >
          <span>{remoteError}</span>
          {/* Client-placed pages refuse server screencasts; only a new server-placed page can render here.
              A relayed WSL host's page streams from its paired machine, and the host can't place one itself. */}
          {remotePageHandle?.placement?.kind === 'client' &&
          !parseRelayedWslHostEnvironmentId(remotePageHandle.environmentId) ? (
            <ReopenBrowserPageOnServerButton
              browserPageId={browserTab.id}
              environmentId={remotePageHandle.environmentId}
              worktreeId={worktreeId}
              reopenUrl={browserTab.url}
              className="h-6 shrink-0 px-2 text-xs"
            />
          ) : null}
          {canReconnectRemoteBrowserStream(streamStatus) ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={onReconnect}
            >
              {t('auto.components.browser.pane.BrowserPane.b71dc3d930', 'Reconnect')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
