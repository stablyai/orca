import { useState } from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { artifactName } from './artifact-display-labels'
import { ArtifactDetailHeader } from './ArtifactDetailHeader'
import { ArtifactPreview } from './ArtifactPreview'
import { ArtifactZoomControls } from './ArtifactZoomControls'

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
  return (
    <>
      <ArtifactDetailHeader
        deleting={deleting}
        deleteDisabled={deleteDisabled}
        item={item}
        title={title}
        zoomControls={<ArtifactZoomControls zoom={zoom} onZoomChange={setZoom} />}
        onClose={onClose}
        onDelete={onDelete}
      />
      <ArtifactPreview shareUrl={item.shareUrl} zoom={zoom} />
    </>
  )
}
