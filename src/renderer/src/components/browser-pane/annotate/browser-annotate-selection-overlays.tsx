import type { RefObject } from 'react'
import {
  getBrowserOverlayAnchor,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../describe-page/browser-annotation-geometry'
import {
  PendingBrowserAnnotationCard,
  type BrowserAnnotationDraft
} from './delivery/pending-browser-annotation-card'
import { interceptAnnotateEscape } from './palette/annotate-escape-interceptor'
import type { BrowserAnnotateTool } from './palette/browser-annotate-tool-types'
import { BrowserAnnotateSelectionBar } from './palette/palette-selection-bar'
import type { useBrowserPageGrabAnnotations } from './grab/use-browser-page-grab-annotations'

/** Renders the multi-selection bar and pending annotation composer card for a browser surface. */
export function BrowserAnnotateSelectionOverlays({
  activeTool,
  notesPageId,
  worktreeId,
  grabAnnotations,
  containerRef,
  portalContainer,
  guestSurfaceRef,
  browserOverlayViewport,
  pendingDraftKey,
  initialDraft,
  onDraftChange,
  onClearDraft
}: {
  activeTool: BrowserAnnotateTool | null
  notesPageId: string
  worktreeId: string
  grabAnnotations: ReturnType<typeof useBrowserPageGrabAnnotations>
  containerRef: RefObject<HTMLDivElement | null>
  portalContainer: HTMLElement | null
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  browserOverlayViewport: BrowserOverlayViewport
  pendingDraftKey: string | null
  initialDraft: BrowserAnnotationDraft | undefined
  onDraftChange: (draft: BrowserAnnotationDraft) => void
  onClearDraft: (key: string) => void
}): React.JSX.Element {
  const {
    pendingAnnotationPayload,
    selectedPayloads = [],
    handleOpenPendingFromSelection,
    handlePickMoreElements,
    handleRemoveSelectedElement,
    handleClearSelectedElements,
    handleCopySelectedElements,
    handleCutSelectedElements,
    handleNavigateGrabSelection,
    handleAddBrowserAnnotation,
    handleCancelPendingBrowserAnnotation
  } = grabAnnotations

  return (
    <>
      {selectedPayloads.length > 0 &&
      !pendingAnnotationPayload &&
      activeTool &&
      activeTool !== 'draw' ? (
        <BrowserAnnotateSelectionBar
          selectedPayloads={selectedPayloads}
          activeTool={activeTool}
          onAnnotate={() => handleOpenPendingFromSelection?.()}
          onCopy={() => handleCopySelectedElements?.()}
          onCut={() => handleCutSelectedElements?.()}
          onRemove={(index) => handleRemoveSelectedElement?.(index)}
          onClear={() => handleClearSelectedElements?.()}
        />
      ) : null}
      {pendingAnnotationPayload ? (
        <PendingBrowserAnnotationCard
          key={pendingDraftKey ?? undefined}
          initialDraft={initialDraft}
          onDraftChange={onDraftChange}
          onEscape={() => interceptAnnotateEscape(notesPageId)}
          payload={pendingAnnotationPayload}
          payloads={selectedPayloads.length > 0 ? selectedPayloads : [pendingAnnotationPayload]}
          worktreeId={worktreeId}
          resolveAnchor={(cardHeight) =>
            getBrowserOverlayAnchor(
              pendingAnnotationPayload,
              containerRef.current,
              guestSurfaceRef.current,
              browserOverlayViewport,
              cardHeight
            )
          }
          portalContainer={portalContainer}
          onAdd={(comment, intent, imagePaths) => {
            if (pendingDraftKey !== null) {
              onClearDraft(pendingDraftKey)
            }
            handleAddBrowserAnnotation(comment, intent, imagePaths)
          }}
          onCancel={handleCancelPendingBrowserAnnotation}
          onRemoveElement={handleRemoveSelectedElement}
          onPickMore={handlePickMoreElements}
          onCopyElements={handleCopySelectedElements}
          onCutElements={handleCutSelectedElements}
          onNavigateElement={handleNavigateGrabSelection}
        />
      ) : null}
    </>
  )
}
