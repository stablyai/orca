import * as React from 'react'
import * as TooltipPrimitive from 'radix-ui/tooltip'

import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { PortalContainerContext, usePortalContainer } from './portal-container-context'

function TooltipProvider({
  delayDuration = 600,
  skipDelayDuration = 0,
  disableHoverableContent = true,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  // Labels must not stay open through pointer hover and block the controls they describe.
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      disableHoverableContent={disableHoverableContent}
      {...props}
    />
  )
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onFocus={(event) => {
        onFocus?.(event)
        // Why: focus restored to the trigger after a mouse-closed dialog/menu/panel must not pop the
        // label; preventDefault skips Radix's open-on-focus unless keyboard or assistive tech moved focus.
        if (!isKeyboardOrVirtualFocus()) {
          event.preventDefault()
        }
      }}
      {...props}
    />
  )
}

const TAB_PREVIEW_CLASSES =
  'w-64 max-w-[calc(100vw-1rem)] border border-border bg-popover p-3 text-popover-foreground shadow-floating motion-safe:animate-in motion-safe:fade-in-0 data-[state=closed]:animate-none'

const LABEL_TOOLTIP_CLASSES =
  'pointer-events-none w-fit origin-(--radix-tooltip-content-transform-origin) animate-in bg-foreground px-3 py-1.5 text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95'

const tooltipContentVariants = cva('z-[90] rounded-md text-xs', {
  variants: {
    variant: {
      default: [LABEL_TOOLTIP_CLASSES, 'whitespace-pre-line text-balance'],
      // Why w-max + cap: short labels stay on one line; long ones wrap instead of leaving the window.
      'single-line': [
        LABEL_TOOLTIP_CLASSES,
        'w-max max-w-[min(var(--radix-tooltip-content-available-width),calc(100vw-1rem))] whitespace-pre-line wrap-break-word'
      ],
      'tab-preview': ['pointer-events-none', TAB_PREVIEW_CLASSES],
      // Why: a preview with its own controls takes the pointer; pair it with hoverable content.
      'tab-preview-interactive': TAB_PREVIEW_CLASSES
    }
  },
  defaultVariants: { variant: 'default' }
})

function TooltipContent({
  className,
  sideOffset = 0,
  showArrow = true,
  portalContainer,
  variant,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> &
  VariantProps<typeof tooltipContentVariants> & {
    showArrow?: boolean
    onPlaced?: () => void
    portalContainer?: HTMLElement | null
  }) {
  const container = usePortalContainer(portalContainer)
  return (
    <PortalContainerContext value={container}>
      <TooltipPrimitive.Portal container={container ?? undefined}>
        <TooltipPrimitive.Content
          data-slot="tooltip-content"
          sideOffset={sideOffset}
          // Tooltip portals must layer above the menus/popovers that trigger them.
          className={cn(tooltipContentVariants({ variant }), className)}
          {...props}
        >
          {children}
          {showArrow ? (
            <TooltipPrimitive.Arrow className="size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
          ) : null}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </PortalContainerContext>
  )
}

function TooltipLabel({
  label,
  children,
  side = 'top',
  sideOffset = 4,
  variant = 'single-line',
  delayDuration,
  onPointerMove,
  onPointerLeave,
  onFocus,
  ...props
}: Omit<React.ComponentProps<typeof TooltipTrigger>, 'asChild' | 'children'> & {
  label?: string | null
  children: React.ReactElement
  side?: React.ComponentProps<typeof TooltipContent>['side']
  sideOffset?: number
  variant?: React.ComponentProps<typeof TooltipContent>['variant']
  delayDuration?: number
}) {
  const hasLabel = Boolean(label)
  const [state, setState] = React.useState({ hasLabel, open: false })
  // Keep the trigger mounted when an optional label appears or disappears.
  if (state.hasLabel !== hasLabel) {
    setState({ hasLabel, open: false })
  }
  // Why a ref: Radix's delayed-open timer can fire after the pointer has moved onto a nested label.
  const insideNestedLabelRef = React.useRef(false)
  const ignoreAncestorLabel = (event: React.SyntheticEvent<HTMLButtonElement>) => {
    // Why no preventDefault: the event bubbles on to any labeled ancestor, which must still open.
    if (!hasLabel) {
      return
    }
    const trigger =
      event.target instanceof Element
        ? event.target.closest('[data-tooltip-label-trigger], [data-slot="tooltip-trigger"]')
        : null
    const nested = Boolean(trigger && trigger !== event.currentTarget)
    insideNestedLabelRef.current = nested
    if (nested && state.open) {
      setState({ hasLabel, open: false })
    }
    if (nested) {
      event.preventDefault()
    }
  }
  return (
    <Tooltip
      open={hasLabel && state.hasLabel === hasLabel && state.open}
      onOpenChange={(open) => {
        if (!open || !insideNestedLabelRef.current) {
          setState({ hasLabel, open })
        }
      }}
      delayDuration={delayDuration}
    >
      <TooltipTrigger
        {...props}
        asChild
        // Why: an unlabeled wrapper must not count as a nested label and silence its ancestor.
        data-slot={hasLabel ? 'tooltip-trigger' : undefined}
        data-tooltip-label-trigger={hasLabel ? '' : undefined}
        onPointerMove={(event) => {
          onPointerMove?.(event)
          ignoreAncestorLabel(event)
        }}
        onPointerLeave={(event) => {
          onPointerLeave?.(event)
          insideNestedLabelRef.current = false
        }}
        onFocus={(event) => {
          onFocus?.(event)
          ignoreAncestorLabel(event)
        }}
      >
        {children}
      </TooltipTrigger>
      {hasLabel ? (
        <TooltipContent side={side} sideOffset={sideOffset} variant={variant}>
          {label}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, TooltipLabel }
