'use client'

import * as React from 'react'
import { XIcon } from 'lucide-react'
import * as SheetPrimitive from 'radix-ui/dialog'
import { useComposedRefs } from 'radix-ui/internal'
import { cva, type VariantProps } from 'class-variance-authority'

import { usePortalContainer } from './portal-container-context'
import { useInsidePopover } from './popover-layer-context'
import { cn } from '@/lib/class-names'
import { handleOverlayCloseAutoFocus } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { OverlayFocusScope, useOverlayFocusScope } from './use-overlay-focus-scope'
import { useGatedOverlayOpen } from '@/lib/overlay-allowed-context'
import { useSuppressInitialFocusRing } from './use-suppress-initial-focus-ring'
import { handleImeOverlayEscape } from '@/lib/text-input/ime/ime-overlay-escape'
import { useTranslate } from '@/i18n/use-translate'

function Sheet({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Root>) {
  // Why: stay controlled while gating; parent `open` still restores the sheet when Tasks returns.
  const gated = useGatedOverlayOpen(open, onOpenChange, defaultOpen)
  return (
    <SheetPrimitive.Root
      data-slot="sheet"
      {...props}
      open={gated.open}
      onOpenChange={gated.onOpenChange}
    />
  )
}

function SheetClose({ ...props }: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ container, ...props }: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  const inherited = usePortalContainer()
  const portalContainer = container === undefined ? (inherited ?? undefined) : container
  return <SheetPrimitive.Portal data-slot="sheet-portal" container={portalContainer} {...props} />
}

function SheetOverlay({
  className,
  style,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  const insidePopover = useInsidePopover()
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-black/55 motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:animate-in data-[state=open]:fade-in-0',
        insidePopover && 'z-[65]',
        className
      )}
      // Disable native dragging: the titlebar hit-test ignores z-index and would drag the window instead of activating sheet controls.
      style={{ ...style, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      {...props}
    />
  )
}

const sheetContentVariants = cva(
  // Match dropdown/dialog surface/border/shadow tokens for a visible edge in either theme.
  'fixed z-50 flex flex-col gap-0 border-floating-border bg-dialog-surface text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.08)] outline-none transition ease-in-out dark:shadow-[0_24px_72px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.06)] motion-safe:data-[state=closed]:animate-out data-[state=closed]:duration-200 motion-safe:data-[state=open]:animate-in data-[state=open]:duration-300',
  {
    variants: {
      side: {
        // Start below the titlebar: the fixed Windows/Linux window controls would sit over the sheet header.
        right:
          'top-[var(--window-controls-height,0px)] right-0 bottom-0 w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-[560px]',
        left: 'inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-[560px]',
        top: 'inset-x-0 top-0 h-auto border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top',
        bottom:
          'inset-x-0 bottom-0 h-auto border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom'
      }
    },
    defaultVariants: {
      side: 'right'
    }
  }
)

function SheetContent({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  overlayClassName,
  overlayStyle,
  style,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> &
  VariantProps<typeof sheetContentVariants> & {
    showCloseButton?: boolean
    overlayClassName?: string
    overlayStyle?: React.CSSProperties
  }) {
  const t = useTranslate()
  const insidePopover = useInsidePopover()
  const { ref: focusScopeRef, scope } = useOverlayFocusScope(props.ref)
  const { ref: initialFocusRingRef, ...initialFocusRingHandlers } = useSuppressInitialFocusRing({
    onKeyDownCapture: props.onKeyDownCapture,
    onBlurCapture: props.onBlurCapture
  })
  const contentRef = useComposedRefs(focusScopeRef, initialFocusRingRef)
  return (
    <SheetPortal>
      <SheetOverlay className={overlayClassName} style={overlayStyle} />
      <OverlayFocusScope value={scope}>
        <SheetPrimitive.Content
          data-slot="sheet-content"
          className={cn(sheetContentVariants({ side }), insidePopover && 'z-[65]', className)}
          // Disable native dragging where portaled sheet headers overlap the titlebar.
          style={{ ...style, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          {...props}
          {...initialFocusRingHandlers}
          ref={contentRef}
          onCloseAutoFocus={(event) => handleOverlayCloseAutoFocus(event, props.onCloseAutoFocus)}
          onEscapeKeyDown={(event) => handleImeOverlayEscape(event, props.onEscapeKeyDown)}
        >
          {children}
          {showCloseButton && (
            <SheetPrimitive.Close
              data-slot="sheet-close"
              className="absolute top-4 right-4 rounded-xs opacity-70 outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
            >
              <XIcon />
              <span className="sr-only">{t('auto.components.ui.sheet.1189e9fe0a', 'Close')}</span>
            </SheetPrimitive.Close>
          )}
        </SheetPrimitive.Content>
      </OverlayFocusScope>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn('flex flex-col gap-1.5 p-4', className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-base font-semibold text-foreground', className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle
}
