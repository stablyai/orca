import React from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type ExpandableMarkdownImageProps = {
  src: string | undefined
  /** Full-resolution source shown in the lightbox; `null` explicitly withholds it instead of falling back to `src`. */
  dialogSrc?: string | null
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
  triggerStyle?: React.CSSProperties
  imageStyle?: React.CSSProperties
  dialogProps?: Omit<
    React.ComponentProps<typeof PanZoomImageDialog>,
    'open' | 'onOpenChange' | 'src' | 'title' | 'showTitle'
  >
}

/** Delegate lightbox focus, Escape and focus restoration to the shared pan/zoom dialog. */
export function ExpandableMarkdownImage({
  src,
  dialogSrc,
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
  triggerStyle,
  imageStyle,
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
        style={triggerStyle}
        type="button"
        {...triggerAttributes}
        className={cn(
          'my-3 block max-w-full cursor-zoom-in border-0 bg-transparent p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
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
        {src ? (
          <img
            src={src}
            alt={alt ?? ''}
            decoding="async"
            style={imageStyle}
            className={cn(className, 'pointer-events-none')}
            onError={onError}
            onLoad={onLoad}
          />
        ) : (
          <span className="text-sm text-muted-foreground">{label}</span>
        )}
      </button>
      <PanZoomImageDialog
        {...dialogProps}
        open={open}
        onOpenChange={setOpen}
        src={dialogSrc === undefined ? src : (dialogSrc ?? undefined)}
        title={label}
        showTitle
      />
    </>
  )
}
