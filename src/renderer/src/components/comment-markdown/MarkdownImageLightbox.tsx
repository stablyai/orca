import React from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { InsideMarkdownAnchorContext } from './markdown-anchor-context'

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
  dialogProps?: Omit<
    React.ComponentProps<typeof PanZoomImageDialog>,
    'open' | 'onOpenChange' | 'src' | 'title' | 'showTitle'
  >
}

/** An image that links to itself: a plain click zooms it, a modified or middle click opens the link. */
export function ZoomableImageLink({
  src,
  alt,
  onClick,
  children,
  ...props
}: Omit<React.ComponentProps<'a'>, 'target' | 'rel'> & {
  src: string
  alt: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = React.useState(false)
  const insideAnchor = React.useContext(InsideMarkdownAnchorContext)
  return (
    <>
      <a
        {...props}
        target="_blank"
        rel="noreferrer"
        className={cn(props.className, !insideAnchor && 'cursor-zoom-in')}
        onClick={(event) => {
          if (insideAnchor || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            onClick?.(event)
            return
          }
          event.stopPropagation()
          event.preventDefault()
          setOpen(true)
        }}
      >
        {children}
      </a>
      {open ? (
        <PanZoomImageDialog
          open
          onOpenChange={setOpen}
          src={src}
          title={alt?.trim() || t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')}
          showTitle
        />
      ) : null}
    </>
  )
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
