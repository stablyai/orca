import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import type { BrowserGuestDocumentEvent } from '../../../../../shared/browser/annotations/browser-guest-document-event'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useRemoteBrowserPageMarkup } from './use-remote-browser-page-markup'
import { useBrowserGuestAnnotateTools } from '../annotate/use-browser-guest-annotate-tools'
import { BrowserGuestAnnotateOverlays } from '../annotate/browser-guest-annotate-overlays'
import { useBrowserPageAnnotateTools } from '../annotate/palette/use-browser-page-annotate-tools'
import { useRemoteStreamedDrawCapture } from '../annotate/palette/use-grab-clean-capture'
import type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from '../assemble-chrome/toolbar/browser-annotate-tool-button'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { createRemoteBrowserGuestToolsTransport } from './remote-browser-guest-tools-transport'
import { useRemoteBrowserGuestDocumentWatch } from './use-remote-browser-guest-document-watch'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'
import type { RemoteBrowserInputQueue } from './remote-browser-input-queue'

/** Annotate, Grab and Draw for a streamed page: the shared picker, run on the host that renders it. */
export function useRemoteBrowserPageAnnotate({
  browserTab,
  workspaceId,
  worktreeId,
  isActive,
  chromeShortcutScope,
  busy,
  frameUrl,
  hasFrame: hasFrameProp,
  frameCleanMark,
  subscribeFrames,
  stagedPage,
  grabSupported,
  grabNavigateSupported,
  imageRef,
  remoteViewportRef,
  markupPortalContainer,
  runtimeEnvironmentId,
  remotePageId,
  runtimeTarget,
  runtimeWorktree,
  lifecycle,
  inputQueue
}: {
  browserTab: BrowserPageState
  workspaceId: string
  worktreeId: string
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  busy: boolean
  frameUrl?: string | null
  hasFrame?: boolean
  /** The shown frame's `cleanMark`; hosts that predate it send none. */
  frameCleanMark?: number | undefined
  subscribeFrames?: (
    listener: (frame: { url: string | null; cleanMark: number | undefined }) => void
  ) => () => void
  stagedPage: boolean
  grabSupported: boolean
  grabNavigateSupported: boolean
  imageRef: React.RefObject<HTMLImageElement | null>
  remoteViewportRef: React.MutableRefObject<HTMLDivElement | null>
  markupPortalContainer: HTMLDivElement | null
  runtimeEnvironmentId: string
  remotePageId: string | null
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  runtimeWorktree: string
  lifecycle: RemoteBrowserStreamLifecycle
  inputQueue: RemoteBrowserInputQueue
}) {
  const t = useTranslate()
  const [documentGeneration, setDocumentGeneration] = useState(0)
  const markup = useRemoteBrowserPageMarkup(imageRef, remoteViewportRef)

  // Hosts without the picker, and pages the host has not created yet, have nothing to pick on.
  const toolsAvailable = grabSupported && !stagedPage
  const hasFrame = hasFrameProp ?? frameUrl !== null
  const isBlankTab = isBlankBrowserUrl(browserTab.url)
  const canPickElements =
    toolsAvailable && !busy && hasFrame && !browserTab.loadError && !isBlankTab
  const toolTargetId = toolsAvailable ? browserTab.id : ''
  const transport = useMemo(
    () =>
      createRemoteBrowserGuestToolsTransport({
        target: runtimeTarget,
        worktree: runtimeWorktree,
        remotePage: () => lifecycle.tokens.remotePage,
        inputQueue,
        navigateSupported: grabNavigateSupported
      }),
    [grabNavigateSupported, inputQueue, lifecycle, runtimeTarget, runtimeWorktree]
  )
  const annotate = useBrowserGuestAnnotateTools({
    browserPageId: browserTab.id,
    toolTargetId,
    worktreeId,
    isActive,
    toolsDisabled: !canPickElements,
    markupIsActive: markup.isActive,
    paletteKeys: true,
    containerRef: remoteViewportRef,
    guestSurfaceRef: imageRef,
    currentDocumentUrl: browserTab.url,
    transport,
    shortcuts: { workspaceId, chromeShortcutScope, bind: false }
  })
  const grabActiveRef = useRef(false)
  useLayoutEffect(() => {
    grabActiveRef.current = annotate.grab.state !== 'idle' && annotate.grab.state !== 'error'
  }, [annotate.grab.state])
  const remoteDocumentKey = `${browserTab.id}\n${runtimeEnvironmentId}\n${remotePageId ?? ''}\n${documentGeneration}`
  const drawCapture = useRemoteStreamedDrawCapture(
    transport,
    grabActiveRef,
    { url: frameUrl ?? null, cleanMark: frameCleanMark },
    remoteDocumentKey,
    subscribeFrames
  )
  const toolSwitch = useBrowserPageAnnotateTools({
    annotationSend: annotate.annotationSend,
    grab: annotate.grab,
    grabAnnotations: annotate.grabAnnotations,
    markup,
    browserTab,
    documentGeneration,
    isBlankTab,
    isActive,
    workspaceId,
    chromeShortcutScope,
    canPickElements,
    toolTargetId,
    documentKey: remoteDocumentKey,
    documentReady: !busy && !browserTab.loading && hasFrame,
    shortcutsEnabled: isActive && toolsAvailable,
    drawCapture
  })
  const handleGuestDocumentEvent = useCallback(
    (event: BrowserGuestDocumentEvent): void => {
      if (event.type === 'documentStart') {
        setDocumentGeneration((generation) => generation + 1)
      }
      annotate.viewportBridge.handleGuestDocumentEvent(event)
    },
    [annotate.viewportBridge]
  )
  useRemoteBrowserGuestDocumentWatch({
    enabled: toolsAvailable && isActive,
    environmentId: runtimeEnvironmentId,
    worktree: runtimeWorktree,
    remotePageId,
    onEvent: handleGuestDocumentEvent
  })
  const { cancelPendingBrowserCapture } = annotate.grabAnnotations
  const { cancel: cancelMarkup } = markup
  useEffect(() => {
    if (!hasFrame || !toolsAvailable) {
      cancelPendingBrowserCapture()
    }
    if (!hasFrame) {
      cancelMarkup()
    }
  }, [cancelMarkup, cancelPendingBrowserCapture, hasFrame, toolsAvailable])

  const annotateTools: {
    tools: BrowserChromeElementTools
    markup: BrowserChromeMarkupTool
    notes: BrowserChromeNoteActions
  } = {
    tools: { ...annotate.elementTools, onStartIntent: toolSwitch.toggleTool },
    markup: {
      active: toolsAvailable ? toolSwitch.activeTool === 'draw' : markup.isActive,
      disabled: toolsAvailable
        ? !canPickElements || annotate.grab.state !== 'idle'
        : !hasFrame || annotate.grab.state !== 'idle',
      onToggle: () => {
        if (toolsAvailable) {
          toolSwitch.toggleTool('draw')
        } else if (markup.isActive) {
          markup.cancel()
        } else {
          void markup.start()
        }
      },
      canShowDiscoveryHint: isActive
    },
    notes: annotate.notes
  }

  const onGrabRef = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    onGrabRef.current = () => {
      const grabIsInteractive = annotate.grab.state !== 'idle' && annotate.grab.state !== 'error'
      if (
        !isActive ||
        !toolsAvailable ||
        markup.isActive ||
        toolSwitch.activeTool === 'draw' ||
        (!canPickElements && !grabIsInteractive)
      ) {
        return
      }
      const hasSelectedElements =
        annotate.grabAnnotations.selectedPayloads.length > 0 ||
        annotate.grabAnnotations.pendingAnnotationPayload !== null
      if (
        grabIsInteractive &&
        hasSelectedElements &&
        annotate.grabAnnotations.handleCopySelectedElements?.()
      ) {
        return
      }
      toolSwitch.toggleTool('copy')
    }
  }, [
    annotate.grab.state,
    annotate.grabAnnotations,
    canPickElements,
    isActive,
    markup.isActive,
    toolSwitch,
    toolsAvailable
  ])
  const onGrab = useCallback((): void => {
    onGrabRef.current()
  }, [])

  return {
    markup,
    pickerAvailable: toolsAvailable,
    onGrab,
    annotateTools,
    annotateOverlays: (
      <BrowserGuestAnnotateOverlays
        markup={markup}
        grab={annotate.grab}
        annotationSend={annotate.annotationSend}
        grabAnnotations={annotate.grabAnnotations}
        containerRef={remoteViewportRef}
        markupPortalContainer={markupPortalContainer}
        guestSurfaceRef={imageRef}
        browserOverlayViewport={annotate.browserOverlayViewport}
        worktreeId={worktreeId}
        currentUrl={browserTab.url}
        toolSwitch={toolsAvailable ? toolSwitch : undefined}
        canPickElements={canPickElements}
        toolsUnavailableReason={
          browserTab.loadError
            ? t('browser.annotatePalette.pageDidNotLoad', "Page didn't load")
            : undefined
        }
        showPaletteKeyHints={toolsAvailable}
        isActive={isActive}
      />
    ),
    // While the picker is armed it owns the pointer: right presses go to the page.
    pagePointerOwned: annotate.grab.state === 'armed' || annotate.grab.state === 'awaiting'
  }
}
