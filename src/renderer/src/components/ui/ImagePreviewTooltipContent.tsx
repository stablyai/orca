import React from 'react'
import { TooltipContent } from '@/components/ui/tooltip'
import { handleImeOverlayEscape } from '@/lib/text-input/ime/ime-overlay-escape'
import { ImagePreviewEscapeContext } from './image-preview-escape-context'

/** A label in an image preview's toolbar: Escape closes the preview along with it. */
export function ImagePreviewTooltipContent(
  props: Omit<React.ComponentProps<typeof TooltipContent>, 'onEscapeKeyDown'>
): React.JSX.Element {
  const closePreview = React.use(ImagePreviewEscapeContext)
  return (
    <TooltipContent
      {...props}
      // Why: the tooltip is the top layer, so without this the first Escape closes only it.
      onEscapeKeyDown={(event) =>
        handleImeOverlayEscape(event, () => {
          // A toolbar menu holding focus is what Escape is for, not the preview under it; nor is a held Escape.
          if (
            !event.repeat &&
            !(event.target instanceof Element && event.target.closest('[role=menu]'))
          ) {
            closePreview?.()
          }
        })
      }
    />
  )
}
