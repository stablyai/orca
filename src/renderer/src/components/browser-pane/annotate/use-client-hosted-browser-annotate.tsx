import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ClientHostedBrowserPagePaneProps } from '../describe-page/browser-page-types'
import type { useClientHostedPageInitialization } from '../navigate/use-client-hosted-page-initialization'
import { bindGuestAnnotationDocument } from './bind-guest-annotation-document'
import { useBrowserPageMarkupCapture } from './capture/use-browser-page-markup-capture'
import { useBrowserGuestAnnotateTools } from './use-browser-guest-annotate-tools'
import { BrowserGuestAnnotateOverlays } from './browser-guest-annotate-overlays'
import { useBrowserPageAnnotateTools } from './palette/use-browser-page-annotate-tools'

/** Annotate, Grab and Draw for a page this desktop draws for a remote workspace; the picker runs on the local guest. */
export function useClientHostedBrowserAnnotate(
  {
    browserTab,
    workspaceId,
    worktreeId,
    runtimeEnvironmentId,
    placement,
    isActive,
    chromeShortcutScope
  }: ClientHostedBrowserPagePaneProps,
  {
    unavailable,
    showFailureOverlay,
    showNewTab,
    loading
  }: Pick<
    ReturnType<typeof useClientHostedPageInitialization>,
    'unavailable' | 'showFailureOverlay' | 'showNewTab'
  > & { loading?: boolean },
  webviewRef: RefObject<Electron.WebviewTag | null>,
  viewportRef: RefObject<HTMLDivElement | null>,
  controlsContainer: HTMLDivElement | null,
  markupPortalContainer: HTMLDivElement | null = null,
  trackingScroller: HTMLDivElement | null = null
) {
  const t = useTranslate()
  const browserPageId = browserTab.id
  const currentUrl = browserTab.url
  const [documentGeneration, setDocumentGeneration] = useState(0)
  const markup = useBrowserPageMarkupCapture(webviewRef)
  const disabled = !isActive || placement === null || unavailable || showFailureOverlay
  const canPickElements = !disabled && !showNewTab
  const annotate = useBrowserGuestAnnotateTools({
    browserPageId,
    worktreeId,
    isActive,
    toolsDisabled: placement === null || unavailable || showFailureOverlay || showNewTab,
    markupIsActive: markup.isActive,
    paletteKeys: true,
    containerRef: viewportRef,
    guestSurfaceRef: webviewRef,
    trackingScroller,
    currentDocumentUrl: currentUrl,
    shortcuts: { workspaceId, chromeShortcutScope, bind: false }
  })
  const browserHostClientId = placement?.browserHostClientId
  const browserHostGeneration = placement?.browserHostGeneration
  const pageHostGeneration = placement?.pageHostGeneration
  const toolSwitch = useBrowserPageAnnotateTools({
    annotationSend: annotate.annotationSend,
    grab: annotate.grab,
    grabAnnotations: annotate.grabAnnotations,
    markup,
    browserTab,
    documentGeneration,
    isBlankTab: showNewTab,
    isActive,
    workspaceId,
    chromeShortcutScope,
    canPickElements,
    documentKey: `${browserPageId}\n${runtimeEnvironmentId}\n${browserHostClientId ?? ''}\n${browserHostGeneration ?? ''}\n${pageHostGeneration ?? ''}\n${documentGeneration}`,
    documentReady: !(loading ?? browserTab.loading),
    shortcutsEnabled: isActive
  })
  // Read at event time, so attaching the guest never depends on the bridge's identity.
  const viewportBridgeRef = useRef(annotate.viewportBridge)
  useLayoutEffect(() => {
    viewportBridgeRef.current = annotate.viewportBridge
  }, [annotate.viewportBridge])
  const bindGuest = useCallback(
    (webview: Electron.WebviewTag) =>
      bindGuestAnnotationDocument(webview, (event) => {
        if (event.type === 'documentStart') {
          setDocumentGeneration((generation) => generation + 1)
        }
        viewportBridgeRef.current.handleGuestDocumentEvent(event)
      }),
    []
  )
  const { cancelPendingBrowserCapture } = annotate.grabAnnotations
  useEffect(() => {
    if (placement === null || unavailable) {
      cancelPendingBrowserCapture()
    }
  }, [cancelPendingBrowserCapture, placement, unavailable])

  const showOverlay = !disabled && markup.isActive && markup.baseImage !== null
  useEffect(() => {
    const webview = webviewRef.current
    if (!webview) {
      return
    }
    // Hide the retained native layer only after capture, so it cannot cover the drawing surface.
    webview.style.display = showFailureOverlay || unavailable || showOverlay ? 'none' : 'flex'
    return () => {
      webview.style.display = 'flex'
    }
  }, [
    webviewRef,
    browserPageId,
    runtimeEnvironmentId,
    browserHostClientId,
    browserHostGeneration,
    pageHostGeneration,
    showFailureOverlay,
    unavailable,
    showOverlay
  ])

  return {
    bindGuest,
    markupOverlayVisible: showOverlay,
    tools: {
      elementTools: { ...annotate.elementTools, onStartIntent: toolSwitch.toggleTool },
      markup: {
        active: toolSwitch.activeTool === 'draw',
        disabled: !canPickElements || annotate.grab.state !== 'idle',
        onToggle: () => toolSwitch.toggleTool('draw'),
        canShowDiscoveryHint: isActive
      },
      notes: annotate.notes
    },
    overlays: (
      <BrowserGuestAnnotateOverlays
        markup={markup}
        grab={annotate.grab}
        annotationSend={annotate.annotationSend}
        grabAnnotations={annotate.grabAnnotations}
        containerRef={viewportRef}
        markupPortalContainer={markupPortalContainer}
        markupControlsContainer={controlsContainer}
        guestSurfaceRef={webviewRef}
        browserOverlayViewport={annotate.browserOverlayViewport}
        worktreeId={worktreeId}
        currentUrl={currentUrl}
        toolSwitch={toolSwitch}
        canPickElements={canPickElements}
        toolsUnavailableReason={
          showFailureOverlay
            ? t('browser.annotatePalette.pageDidNotLoad', "Page didn't load")
            : undefined
        }
        showPaletteKeyHints
        isActive={isActive}
      />
    )
  }
}
