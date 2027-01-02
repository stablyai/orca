'use client'

import * as React from 'react'
import * as HoverCardPrimitive from 'radix-ui/hover-card'
import { useComposedRefs, useControllableState } from 'radix-ui/internal'
import { cva, type VariantProps } from 'class-variance-authority'

import { useInsidePopover } from './popover-layer-context'
import { usePortalContainer } from './portal-container-context'
import { cn } from '@/lib/class-names'

const HoverCardInteractionContext = React.createContext<{
  dismiss: () => void
  reset: () => void
  contentRef?: React.Ref<HTMLDivElement>
}>({
  dismiss: () => {},
  reset: () => {}
})

function HoverCard({
  open: controlledOpen,
  defaultOpen,
  onOpenChange,
  contentRef,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root> & {
  contentRef?: React.Ref<HTMLDivElement>
}) {
  const [open, setOpen] = useControllableState({
    prop: controlledOpen,
    defaultProp: defaultOpen ?? false,
    onChange: onOpenChange,
    caller: 'HoverCard'
  })
  const blocked = React.useRef(false)
  const dismiss = React.useCallback(() => {
    blocked.current = true
    setOpen(false)
  }, [setOpen])
  const reset = React.useCallback(() => {
    blocked.current = false
  }, [])
  const interaction = React.useMemo(
    () => ({ dismiss, reset, contentRef }),
    [dismiss, reset, contentRef]
  )
  return (
    <HoverCardInteractionContext value={interaction}>
      <HoverCardPrimitive.Root
        data-slot="hover-card"
        {...props}
        open={open}
        onOpenChange={(next) => {
          if (!next || !blocked.current) {
            setOpen(next)
          }
        }}
      />
    </HoverCardInteractionContext>
  )
}

function HoverCardTrigger({
  onPointerDown,
  onPointerLeave,
  onContextMenu,
  onFocus,
  onBlur,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  const { dismiss, reset } = React.useContext(HoverCardInteractionContext)
  return (
    <HoverCardPrimitive.Trigger
      data-slot="hover-card-trigger"
      {...props}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        dismiss()
      }}
      onContextMenu={(event) => {
        onContextMenu?.(event)
        dismiss()
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        reset()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        // Only keyboard focus previews: a click, or focus put back after a pointer-driven Back, must not.
        if (!(event.target instanceof Element && event.target.matches(':focus-visible'))) {
          event.preventDefault()
        }
      }}
      onBlur={(event) => {
        onBlur?.(event)
        reset()
      }}
    />
  )
}

const hoverCardContentVariants = cva('', {
  variants: {
    variant: {
      default: 'w-64 p-4',
      'workspace-details':
        'w-[360px] max-w-[calc(100vw-2rem)] max-h-[28rem] overflow-y-auto p-3 text-xs scrollbar-sleek',
      // A list row's details beside its panel: compact, one short fact per line.
      'row-details':
        'max-h-(--radix-hover-card-content-available-height) w-64 overflow-y-auto p-2.5 text-xs leading-4 [overflow-wrap:anywhere]',
      // The same beside the chat's opaque list, whose surface it matches.
      'chat-row-details':
        'max-h-(--radix-hover-card-content-available-height) w-64 overflow-y-auto bg-popover p-2.5 text-xs leading-4 [overflow-wrap:anywhere]'
    },
    motion: {
      default:
        'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
      // Sidebar rows: a quick settle, since the card glides from row to row.
      row: 'ease-in-out data-[state=closed]:animate-out data-[state=closed]:duration-150 data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-98 data-[state=open]:animate-in data-[state=open]:duration-150 motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98',
      none: ''
    }
  },
  defaultVariants: { variant: 'default', motion: 'default' }
})

function HoverCardContent({
  className,
  variant,
  motion,
  align = 'center',
  sideOffset = 4,
  ref,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content> &
  VariantProps<typeof hoverCardContentVariants>) {
  const insidePopover = useInsidePopover()
  const composedRef = useComposedRefs(ref, React.useContext(HoverCardInteractionContext).contentRef)
  return (
    <HoverCardPrimitive.Portal
      data-slot="hover-card-portal"
      container={usePortalContainer() ?? undefined}
    >
      <HoverCardPrimitive.Content
        ref={composedRef}
        data-slot="hover-card-content"
        data-row-hover-card={motion === 'row' ? '' : undefined}
        data-inside-popover={insidePopover ? '' : undefined}
        align={align}
        sideOffset={sideOffset}
        // Match dropdown surface/border/shadow tokens so hover cards remain distinct from the dark canvas.
        className={cn(
          'z-50 origin-(--radix-hover-card-content-transform-origin) rounded-md border border-floating-border bg-floating-surface text-popover-foreground shadow-[0_16px_36px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-2xl outline-hidden dark:shadow-[0_20px_44px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.04)]',
          // Opened from popover content (z-[60]): stack over it, on the menu layer.
          insidePopover && 'z-[70]',
          hoverCardContentVariants({ variant, motion }),
          className
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
