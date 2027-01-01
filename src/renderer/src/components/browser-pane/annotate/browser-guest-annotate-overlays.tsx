import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { useHeldGrabAction } from './palette/use-held-grab-action'
import { useCallback, useEffect, useState } from 'react'
import { registerAnnotateEscapeInterceptor } from './palette/annotate-escape-interceptor'
import { useAnnotateKeyPage } from './palette/use-annotate-key-page'
import { useHeldGrabPick } from './palette/use-held-grab-pick'
import { useNotesTrayPlacement } from './palette/use-notes-tray-placement'
import { returnFocusAfterNotesClose } from './palette/palette-focus-and-fit'
import { createPortal } from 'react-dom'
import type { RefObject } from 'react'
import { GrabConfirmationMenu } from './grab/grab-confirmation-menu'
import { useTranslate } from '@/i18n/use-translate'
import { MarkupOverlay } from './MarkupOverlay'
import { ipcBrowserGuestToolsTransport } from './browser-guest-tools-transport'
import type { MarkupModeController } from './capture/useMarkupMode'
import type { GrabModeHook } from './grab/useGrabMode'
import type {
  OverlayRectSource,
  BrowserOverlayViewport
} from '../describe-page/browser-annotation-geometry'
import { BrowserPageAnnotationTray } from './browser-page-annotation-tray'
import { BrowserPageGrabToast } from './grab/browser-page-grab-toast'
import type { BrowserAnnotationDraft } from './delivery/pending-browser-annotation-card'
import { BrowserAnnotateSelectionOverlays } from './browser-annotate-selection-overlays'
import {
  browserAnnotationDraftKey,
  useBrowserAnnotationDrafts
} from './delivery/use-browser-annotation-drafts'
import type { useBrowserPageAnnotationSend } from './delivery/use-browser-page-annotation-send'
import type { useBrowserPageGrabAnnotations } from './grab/use-browser-page-grab-annotations'
import { BrowserAnnotateToolPalette } from './palette/BrowserAnnotateToolPalette'
import type { MarkupPaletteDensity } from './palette/MarkupPaletteTools'
import { BrowserAnnotatePaletteNotes } from './palette/browser-annotate-palette-send'
import { BrowserAnnotationSendMenuContent } from './delivery/BrowserAnnotationSendMenuContent'
import { browserAnnotatePaletteHint } from './palette/browser-annotate-palette-hint'
import type { BrowserAnnotateToolSwitch } from './palette/use-browser-annotate-tool-switch'

/** Pair guest tools with all their result overlays so every surface that arms a picker can display its result. */
export function BrowserGuestAnnotateOverlays({
  markup,
  grab,
  annotationSend,
  grabAnnotations,
  containerRef,
  markupPortalContainer,
  markupControlsContainer,
  guestSurfaceRef,
  browserOverlayViewport,
  worktreeId,
  currentUrl,
  toolSwitch,
  canPickElements = false,
  showPaletteKeyHints = false,
  toolsUnavailableReason,
  isActive
}: {
  markup?: MarkupModeController
  grab: GrabModeHook
  annotationSend: ReturnType<typeof useBrowserPageAnnotationSend>
  grabAnnotations: ReturnType<typeof useBrowserPageGrabAnnotations>
  containerRef: RefObject<HTMLDivElement | null>
  markupPortalContainer?: HTMLDivElement | null
  markupControlsContainer?: HTMLDivElement | null
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  browserOverlayViewport: BrowserOverlayViewport
  worktreeId: string
  currentUrl?: string
  toolSwitch?: BrowserAnnotateToolSwitch
  /** False on blank tabs, where the picker and Draw have nothing to work on. */
  canPickElements?: boolean
  /** Only where the A/G/D keys are wired. */
  showPaletteKeyHints?: boolean
  /** Why the tools can't be used (a failed load); the palette's disabled tools say it. */
  toolsUnavailableReason?: string
  isActive: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [drawSlot, setDrawSlot] = useState<HTMLElement | null>(null)
  const [drawDensity, setDrawDensity] = useState<MarkupPaletteDensity>('full')
  const [drawPopupPlacement, setDrawPopupPlacement] = useState<{
    side: 'top' | 'bottom'
    offset: number
  }>({ side: 'top', offset: 6 })
  const [notesRevealSignal, setNotesRevealSignal] = useState(0)
  const [notesOpen, setNotesOpen] = useState(false)
  const notesPlacement = useNotesTrayPlacement(containerRef, notesOpen)
  const {
    pendingAnnotationPayload,
    selectedPayloads = [],
    handleCopySelectedElements,
    grabIntent,
    grabMenuActionTakenRef,
    handleGrabCopy,
    handleGrabCopyScreenshot,
    grabToast,
    grabToastTimerRef,
    dismissGrabToast,
    copyGrabScreenshot,
    setGrabToast
  } = grabAnnotations
  const markupTarget = markupPortalContainer ?? containerRef.current
  const {
    browserAnnotations,
    annotationTraySendOpen,
    handleAnnotationTraySendOpenChange,
    activeGroupId,
    browserAnnotationsPrompt,
    includePageDetails,
    handleIncludePageDetailsChange,
    handleBrowserAnnotationsSentToAgent,
    handleBrowserAnnotationsHandedOff,
    canSendBrowserAnnotations,
    handleCopyBrowserAnnotations,
    browserAnnotationsCopied,
    createBrowserAnnotationsClearRequest,
    sendableAnnotationCount,
    handleDeleteBrowserAnnotation,
    handleUpdateBrowserAnnotation
  } = annotationSend

  const activeTool = toolSwitch?.activeTool ?? null
  const notesPageId = toolSwitch?.toolTargetId ?? grab.browserPageId ?? ''
  const documentOwner = toolSwitch?.drawOwner ?? notesPageId
  const draftOwner = `${worktreeId}\n${documentOwner}\n${currentUrl?.split('#')[0] ?? ''}`
  // Picking more closes the card and moves its visual anchor, but continues the same draft.
  const [draftAnchor, setDraftAnchor] = useState<{ owner: string; key: string } | null>(null)
  const [prevPendingDraftKey, setPrevPendingDraftKey] = useState<string | null>(null)
  const [cardSession, setCardSession] = useState(0)
  const retainedDraftKey =
    draftAnchor &&
    activeTool === 'annotate' &&
    draftAnchor.owner === draftOwner &&
    selectedPayloads.some((payload) => browserAnnotationDraftKey(payload) === draftAnchor.key)
      ? draftAnchor.key
      : null
  const pendingDraftKey = pendingAnnotationPayload
    ? (retainedDraftKey ?? browserAnnotationDraftKey(pendingAnnotationPayload))
    : null
  const drafts = useBrowserAnnotationDrafts(
    toolSwitch,
    currentUrl,
    pendingDraftKey,
    selectedPayloads,
    grab.cancelledByNavigation || !canPickElements
  )
  const initialDraft = drafts.get(pendingDraftKey)
  const ownerChanged = draftAnchor !== null && draftAnchor.owner !== draftOwner
  const keySwitchedToExistingDraft =
    prevPendingDraftKey !== null &&
    pendingDraftKey !== null &&
    prevPendingDraftKey !== pendingDraftKey &&
    initialDraft !== undefined
  if (prevPendingDraftKey !== pendingDraftKey) {
    setPrevPendingDraftKey(pendingDraftKey)
  }
  if (draftAnchor && retainedDraftKey === null) {
    setDraftAnchor(null)
  }
  if (ownerChanged || keySwitchedToExistingDraft) {
    // A mounted card would write its local text into the next page or over an existing draft.
    setCardSession((session) => session + 1)
  }
  if (activeTool !== 'annotate' && notesOpen) {
    setNotesOpen(false)
  }
  // Esc closes an open list first (from the palette, the list or the page) and hands focus back to the chip;
  // the next Esc leaves the mode. The picker asks this interceptor before exiting.
  useAnnotateKeyPage({
    pageId: notesPageId,
    containerRef,
    markupPortalContainer,
    paletteToolActive: activeTool !== null,
    grabActive: grab.state !== 'idle',
    markupActive: markup?.isActive === true
  })
  useEffect(() => {
    if (!notesOpen) {
      return
    }
    return registerAnnotateEscapeInterceptor(notesPageId, () => {
      setNotesOpen(false)
      returnFocusAfterNotesClose(containerRef.current)
      return true
    })
  }, [containerRef, notesOpen, notesPageId])
  const { set: setDraft } = drafts
  const onPendingDraftChange = useCallback(
    (draft: BrowserAnnotationDraft): void => {
      if (pendingDraftKey !== null) {
        setDraft(pendingDraftKey, draft)
      }
    },
    [pendingDraftKey, setDraft]
  )
  const { payload: paletteHeldPayload, retire: retireHeldPick } = useHeldGrabPick({
    grab,
    grabIntent,
    activeTool,
    owner: documentOwner,
    pageId: notesPageId,
    currentUrl
  })
  const heldPayload = toolSwitch
    ? paletteHeldPayload
    : grab.state === 'confirming' && grabIntent === 'copy'
      ? grab.payload
      : null
  const retirePick = useCallback(
    (payload: BrowserGrabPayload) => {
      retireHeldPick(payload)
      if (!toolSwitch && grab.payload === payload) {
        grab.cancel()
      }
    },
    [grab, retireHeldPick, toolSwitch]
  )
  const runPaletteGrabAction = useHeldGrabAction(
    heldPayload,
    notesPageId,
    retirePick,
    grab.transport
  )
  // Leaving the mode with the Send menu open must not leave its agent-target mode behind.
  const { annotationBannerSendOpen, handleAnnotationBannerSendOpenChange } = annotationSend
  useEffect(() => {
    if (toolSwitch && activeTool === null && annotationBannerSendOpen) {
      handleAnnotationBannerSendOpenChange(false)
    }
  }, [activeTool, annotationBannerSendOpen, handleAnnotationBannerSendOpenChange, toolSwitch])
  const paletteHint = activeTool
    ? browserAnnotatePaletteHint({
        t,
        activeTool,
        grab,
        grabIntent,
        hasPendingAnnotation: pendingAnnotationPayload !== null,
        selectedElementsCount: selectedPayloads.length,
        browserAnnotationsLength: browserAnnotations.length,
        drawWaitingForPage: toolSwitch?.drawWaitingForPage ?? false,
        canNavigateDom: Boolean(grabAnnotations.handleNavigateGrabSelection)
      })
    : null

  return (
    <>
      {activeTool && paletteHint && toolSwitch ? (
        <BrowserAnnotateToolPalette
          boundsRef={containerRef}
          // Only browser pages mirror Alt from a focused page; the preview's guest forwards no keys.
          pageId={showPaletteKeyHints ? toolSwitch.toolTargetId : null}
          ownerPageId={toolSwitch.toolTargetId}
          labelAvoidFrameRef={
            grab.transport === ipcBrowserGuestToolsTransport ? guestSurfaceRef : undefined
          }
          activeTool={activeTool}
          onSelectTool={toolSwitch.selectTool}
          onDone={toolSwitch.exit}
          canPickElements={canPickElements}
          unavailableReason={toolsUnavailableReason}
          showKeyHints={showPaletteKeyHints}
          drawWaitingForPage={toolSwitch?.drawWaitingForPage ?? false}
          drawHasActions={markup?.baseImage !== null}
          hint={paletteHint.text}
          hintIsError={paletteHint.isError}
          hintKeepsWhenCompact={paletteHint.keepWhenCompact === true}
          annotateActions={
            browserAnnotations.length > 0
              ? (short, popupSide, tooltipOffset) => (
                  <BrowserAnnotatePaletteNotes
                    count={browserAnnotations.length}
                    short={short}
                    popupSide={popupSide}
                    tooltipOffset={tooltipOffset}
                    notesOpen={notesOpen}
                    onShowNotes={() => {
                      if (notesOpen) {
                        setNotesOpen(false)
                        return
                      }
                      setNotesOpen(true)
                      setNotesRevealSignal((signal) => signal + 1)
                    }}
                    sendOpen={annotationBannerSendOpen}
                    onSendOpenChange={handleAnnotationBannerSendOpenChange}
                    sendDisabled={!browserAnnotationsPrompt}
                    sendMenu={
                      <BrowserAnnotationSendMenuContent
                        worktreeId={worktreeId}
                        groupId={activeGroupId ?? worktreeId}
                        prompt={browserAnnotationsPrompt}
                        includePageDetails={includePageDetails}
                        onIncludePageDetailsChange={handleIncludePageDetailsChange}
                        onPromptDelivered={handleBrowserAnnotationsSentToAgent}
                        onPromptHandedOff={handleBrowserAnnotationsHandedOff}
                        canSendPrompt={canSendBrowserAnnotations}
                      />
                    }
                  />
                )
              : null
          }
          // Copied belongs to the pick it copied; a new pick within the toast's 2 s starts fresh.
          grabCopyDone={grabToast?.copied === true && grabToast.payload === heldPayload}
          grabPicked={heldPayload !== null || selectedPayloads.length > 0}
          grabCanScreenshot={Boolean(
            heldPayload?.screenshot?.dataUrl?.startsWith('data:image/png;')
          )}
          onGrabCopy={() => {
            if (selectedPayloads.length > 0) {
              handleCopySelectedElements?.()
              return
            }
            if (heldPayload) {
              runPaletteGrabAction(() => {
                handleGrabCopy(heldPayload)
                grabMenuActionTakenRef.current = false
              })
            }
          }}
          onGrabScreenshot={() => {
            if (heldPayload) {
              runPaletteGrabAction(() => {
                handleGrabCopyScreenshot(heldPayload)
                grabMenuActionTakenRef.current = false
              })
            }
          }}
          onDrawSlotChange={setDrawSlot}
          onDrawDensityChange={setDrawDensity}
          onDrawPopupPlacementChange={setDrawPopupPlacement}
          isActive={isActive}
        />
      ) : null}
      {markup?.isActive && markup.baseImage && markupTarget
        ? createPortal(
            <MarkupOverlay
              key={toolSwitch?.drawSession ?? 0}
              baseImage={markup.baseImage}
              busy={markup.state === 'composing'}
              onComplete={(input) => void markup.complete(input)}
              // Esc and Cancel go through the switch, so a discarded drawing can be undone.
              onCancel={toolSwitch ? toolSwitch.exit : markup.cancel}
              controlsContainer={markupControlsContainer}
              paletteSlot={toolSwitch ? drawSlot : undefined}
              ownerPageId={toolSwitch?.toolTargetId ?? notesPageId}
              paletteDensity={drawDensity}
              palettePopupSide={drawPopupPlacement.side}
              paletteTooltipOffset={drawPopupPlacement.offset}
              initialShapes={toolSwitch?.restoredShapes}
              onShapesChange={toolSwitch?.reportShapes}
            />,
            markupTarget
          )
        : null}
      <BrowserAnnotateSelectionOverlays
        key={cardSession}
        activeTool={activeTool}
        notesPageId={notesPageId}
        worktreeId={worktreeId}
        grabAnnotations={grabAnnotations}
        containerRef={containerRef}
        portalContainer={containerRef.current}
        guestSurfaceRef={guestSurfaceRef}
        browserOverlayViewport={browserOverlayViewport}
        pendingDraftKey={pendingDraftKey}
        initialDraft={initialDraft}
        onDraftChange={onPendingDraftChange}
        onClearDraft={drafts.remove}
        onPickMore={() => {
          if (pendingDraftKey !== null) {
            setDraftAnchor({ owner: draftOwner, key: pendingDraftKey })
          }
          grabAnnotations.handlePickMoreElements()
        }}
      />
      {browserAnnotations.length > 0 && (activeTool === null || notesOpen) ? (
        <BrowserPageAnnotationTray
          revealSignal={notesRevealSignal}
          placement={notesPlacement}
          onDismiss={
            activeTool === null
              ? undefined
              : () => {
                  setNotesOpen(false)
                  containerRef.current
                    ?.querySelector<HTMLElement>('[data-browser-annotate-notes-chip]')
                    ?.focus({ preventScroll: true })
                }
          }
          browserAnnotations={browserAnnotations}
          currentUrl={currentUrl}
          annotationTraySendOpen={annotationTraySendOpen}
          handleAnnotationTraySendOpenChange={handleAnnotationTraySendOpenChange}
          worktreeId={worktreeId}
          activeGroupId={activeGroupId}
          browserAnnotationsPrompt={browserAnnotationsPrompt}
          includePageDetails={includePageDetails}
          handleIncludePageDetailsChange={handleIncludePageDetailsChange}
          handleBrowserAnnotationsSentToAgent={handleBrowserAnnotationsSentToAgent}
          handleBrowserAnnotationsHandedOff={handleBrowserAnnotationsHandedOff}
          canSendBrowserAnnotations={canSendBrowserAnnotations}
          handleCopyBrowserAnnotations={handleCopyBrowserAnnotations}
          browserAnnotationsCopied={browserAnnotationsCopied}
          createBrowserAnnotationsClearRequest={createBrowserAnnotationsClearRequest}
          sendableAnnotationCount={sendableAnnotationCount}
          handleDeleteBrowserAnnotation={handleDeleteBrowserAnnotation}
          handleUpdateBrowserAnnotation={handleUpdateBrowserAnnotation}
        />
      ) : null}
      <GrabConfirmationMenu
        grab={grab}
        payload={heldPayload}
        menuActionTakenRef={grabMenuActionTakenRef}
        containerRef={containerRef}
        guestSurfaceRef={guestSurfaceRef}
        onCopy={() => {
          if (heldPayload) {
            runPaletteGrabAction(() => handleGrabCopy(heldPayload))
          }
        }}
        onScreenshot={() => {
          if (heldPayload) {
            runPaletteGrabAction(() => handleGrabCopyScreenshot(heldPayload))
          }
        }}
      />

      {/* Inline toast bubble; flips above the element when near the viewport bottom so it doesn't occlude it. */}
      {grabToast ? (
        <BrowserPageGrabToast
          grabToast={grabToast}
          grabToastTimerRef={grabToastTimerRef}
          dismissGrabToast={dismissGrabToast}
          copyGrabScreenshot={copyGrabScreenshot}
          setGrabToast={setGrabToast}
        />
      ) : null}
    </>
  )
}
