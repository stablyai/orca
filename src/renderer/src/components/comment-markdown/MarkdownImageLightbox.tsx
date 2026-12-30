import React from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type ExpandableMarkdownImageProps = {
  src: string | undefined
  /** A smaller copy painted inline over `spacer`; the dialog keeps `src`. Whole screen pixels
   *  (`pixelPx` CSS pixels each) keep it sharp. */
  preview?: { src: string; pixelPx: number }
  alt?: string
  className?: string
  triggerClassName?: string
  onError?: () => void
  onLoad?: React.ReactEventHandler<HTMLImageElement>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  triggerLabel?: string
  onClick?: React.MouseEventHandler<HTMLButtonElement>
  onAuxClick?: React.MouseEventHandler<HTMLButtonElement>
  triggerAttributes?: Record<`data-${string}`, string | undefined>
  triggerRef?: React.Ref<HTMLButtonElement>
  /** Replaces the fallback label and sizes the trigger until the image loads. */
  spacer?: React.ReactNode
  /** Shows the loaded image over its `spacer`, which keeps sizing the trigger. */
  spacerRevealed?: boolean
  dialogProps?: Omit<
    React.ComponentProps<typeof PanZoomImageDialog>,
    'open' | 'onOpenChange' | 'src' | 'title' | 'showTitle'
  >
}

/** Delegate lightbox focus, Escape and focus restoration to the shared pan/zoom dialog. */
export function ExpandableMarkdownImage({
  src,
  preview,
  alt,
  className,
  triggerClassName,
  onError,
  onLoad,
  open: controlledOpen,
  onOpenChange,
  triggerLabel,
  onClick,
  onAuxClick,
  triggerAttributes,
  triggerRef,
  spacer,
  spacerRevealed = false,
  dialogProps
}: ExpandableMarkdownImageProps): React.JSX.Element {
  const t = useTranslate()
  const [internalOpen, setInternalOpen] = React.useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = (nextOpen: boolean): void => {
    if (controlledOpen === undefined) {
      setInternalOpen(nextOpen)
    }
    onOpenChange?.(nextOpen)
  }
  const label = alt?.trim() || t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        {...triggerAttributes}
        className={cn(
          'my-3 block max-w-full cursor-zoom-in border-0 bg-transparent p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          spacer && 'relative',
          spacer && !spacerRevealed && 'overflow-clip',
          triggerClassName
        )}
        onClick={(event) => {
          event.stopPropagation()
          onClick?.(event)
          if (!event.defaultPrevented) {
            event.preventDefault()
            setOpen(true)
          }
        }}
        onAuxClick={onAuxClick}
        aria-label={
          triggerLabel ?? t('auto.components.sidebar.MarkdownImageLightbox.expand', 'Expand image')
        }
      >
        {spacer}
        {src ? (
          <img
            src={preview?.src ?? src}
            alt={alt ?? ''}
            decoding="async"
            className={cn(
              className,
              'pointer-events-none',
              spacer && 'absolute inset-0',
              spacer && (spacerRevealed ? 'max-h-none max-w-none object-fill' : 'invisible')
            )}
            style={
              preview && spacerRevealed
                ? {
                    width: `round(100%, ${preview.pixelPx}px)`,
                    height: `round(100%, ${preview.pixelPx}px)`
                  }
                : undefined
            }
            onError={onError}
            onLoad={onLoad}
          />
        ) : spacer ? null : (
          <span className="text-sm text-muted-foreground">{label}</span>
        )}
      </button>
      <PanZoomImageDialog
        {...dialogProps}
        open={open}
        onOpenChange={setOpen}
        src={src}
        title={label}
        showTitle
      />
    </>
  )
}
