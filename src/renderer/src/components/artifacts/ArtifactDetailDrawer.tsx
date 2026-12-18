import { useState, useSyncExternalStore } from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { getUIZoomFactor } from '@/app-shell/chrome/ui-zoom'
import { artifactName } from './artifact-display-labels'
import { ARTIFACT_ZOOM_MAX } from './artifact-zoom'
import { ArtifactDetailHeader } from './ArtifactDetailHeader'
import { ArtifactPreview } from './ArtifactPreview'
import { ArtifactZoomControls } from './ArtifactZoomControls'

// Electron clamps guest zoom factors above 5; the preview zoom multiplies Orca's UI zoom.
const ELECTRON_MAX_ZOOM_FACTOR = 5

// UI zoom changes resize the renderer viewport.
function subscribeToUIZoom(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

export function ArtifactDetailDrawer({
  item,
  deleting,
  deleteDisabled,
  onClose,
  onClosed,
  onDelete
}: {
  item: ArtifactListItem | null
  deleting: boolean
  deleteDisabled: boolean
  onClose: () => void
  /** After the sheet returns focus on close; refocuses the page if the row that opened it was deleted. */
  onClosed: () => void
  onDelete: (item: ArtifactListItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Sheet open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!event.defaultPrevented) {
            onClosed()
          }
        }}
        // Electron webviews cannot paint within transformed ancestors; suppress the sheet slide. Reserve macOS traffic-light width; the variable is zero on Windows/Linux.
        className="h-full w-[min(96rem,calc(100vw-var(--mac-traffic-lights-width,0px)))] max-w-none translate-x-0 p-0 sm:max-w-[min(96rem,calc(100vw-var(--mac-traffic-lights-width,0px)))] data-[state=closed]:translate-x-0 data-[state=open]:translate-x-0"
      >
        {item ? (
          <div className="flex h-full min-h-0 flex-col">
            <VisuallyHidden.Root asChild>
              <SheetDescription>
                {t(
                  'auto.components.artifacts.ArtifactDetailDrawer.description',
                  'Preview and manage this shared artifact.'
                )}
              </SheetDescription>
            </VisuallyHidden.Root>
            {/* Keyed and mounted only while open, so every artifact selection starts at actual size. */}
            <ArtifactDetailBody
              key={item.artifact.slug}
              item={item}
              title={
                <SheetTitle className="truncate text-base font-semibold">
                  {artifactName(item)}
                </SheetTitle>
              }
              deleting={deleting}
              deleteDisabled={deleteDisabled}
              onClose={onClose}
              onDelete={onDelete}
            />
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

function ArtifactDetailBody({
  item,
  title,
  deleting,
  deleteDisabled,
  onClose,
  onDelete
}: {
  item: ArtifactListItem
  title: React.ReactNode
  deleting: boolean
  deleteDisabled: boolean
  onClose: () => void
  onDelete: (item: ArtifactListItem) => void
}): React.JSX.Element {
  const [zoom, setZoom] = useState(1)
  const uiZoomFactor = useSyncExternalStore(subscribeToUIZoom, getUIZoomFactor)
  // Keep the label honest: stops Electron cannot render at this UI zoom are unavailable.
  const maxZoom = Math.min(ARTIFACT_ZOOM_MAX, ELECTRON_MAX_ZOOM_FACTOR / uiZoomFactor)
  const shownZoom = Math.min(zoom, maxZoom)
  return (
    <>
      <ArtifactDetailHeader
        deleting={deleting}
        deleteDisabled={deleteDisabled}
        item={item}
        title={title}
        zoomControls={
          <ArtifactZoomControls zoom={shownZoom} max={maxZoom} onZoomChange={setZoom} />
        }
        onClose={onClose}
        onDelete={onDelete}
      />
      <ArtifactPreview shareUrl={item.shareUrl} zoom={shownZoom} />
    </>
  )
}
