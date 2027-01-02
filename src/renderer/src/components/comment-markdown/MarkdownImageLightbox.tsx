import React from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type ExpandableMarkdownImageProps = {
  src: string | undefined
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
  /** False when the caller shows its own lightbox; the trigger still reports open state. */
  lightbox?: boolean
  dialogProps?: Omit<
    React.ComponentProps<typeof PanZoomImageDialog>,
    'open' | 'onOpenChange' | 'src' | 'title' | 'showTitle'
  >
}

/** Delegate lightbox focus, Escape and focus restoration to the shared pan/zoom dialog. */
export function ExpandableMarkdownImage({
  src,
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
  lightbox = true,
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
          spacer && 'relative overflow-clip',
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
            src={src}
            alt={alt ?? ''}
            decoding="async"
            className={cn(className, 'pointer-events-none', spacer && 'invisible absolute inset-0')}
            onError={onError}
            onLoad={onLoad}
          />
        ) : spacer ? null : (
          <span className="text-sm text-muted-foreground">{label}</span>
        )}
      </button>
      {lightbox ? (
        <PanZoomImageDialog
          {...dialogProps}
          open={open}
          onOpenChange={setOpen}
          src={src}
          title={label}
          showTitle
        />
      ) : null}
    </>
  )
}
