'use client'

import * as React from 'react'
import { Portal } from 'radix-ui/portal'
import * as PopoverPrimitive from 'radix-ui/popover'
import { useComposedRefs } from 'radix-ui/internal'
import { cva } from 'class-variance-authority'

import { cn } from '@/lib/class-names'
import { handleOverlayCloseAutoFocus } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { getWheelScrollDeltaY } from '@/lib/dom/wheel-scroll-delta'
import { ignoreAgentInputFocusOutside } from './agent-input-overlay-dismissal'
import { OverlayFocusScope, useOverlayFocusScope } from './use-overlay-focus-scope'
import { useSuppressInitialFocusRing } from './use-suppress-initial-focus-ring'
import { handleImeOverlayEscape } from '@/lib/text-input/ime/ime-overlay-escape'
import { PortalContainerContext, usePortalContainer } from './portal-container-context'
import {
  MENU_SURFACE_CLASS,
  TRANSLUCENT_MENU_SURFACE,
  TRANSLUCENT_MENU_MOTION
} from './menu-surface'
import { SECURITY_SURFACE_CLASS } from './security-surface'
import { PopoverLayerContext } from './popover-layer-context'

// React delegates wheel passively, so native defaultPrevented may not reflect synthetic cancellation.
const consumerPreventedWheelEvents = new WeakSet<WheelEvent>()

type PopoverTone =
  | 'translucent'
  | 'default'
  | 'inverted'
  | 'menu'
  | 'security'
  | 'panel'
  | 'search'
  | 'bare'

const FLOATING_SHADOW =
  'shadow-[0_16px_36px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.14)] dark:shadow-[0_20px_44px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.04)]'

const FLOATING_SURFACE = cn(
  'overflow-hidden rounded-md border border-floating-border bg-floating-surface text-popover-foreground backdrop-blur-2xl',
  FLOATING_SHADOW
)

const popoverToneVariants = cva('', {
  variants: {
    tone: {
      default: FLOATING_SURFACE,
      translucent: cn(FLOATING_SURFACE, TRANSLUCENT_MENU_SURFACE),
      search: cn(
        'overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground backdrop-blur-none',
        FLOATING_SHADOW,
        'shadow-floating'
      ),
      // A still, unpainted layer for content that draws its own card.
      bare: 'pointer-events-none animate-none overflow-visible data-[state=closed]:animate-none data-[state=open]:animate-none',
      // The callout arrow sits outside the box.
      inverted:
        'overflow-visible rounded-lg bg-foreground p-2.5 text-xs text-background shadow-floating',
      menu: cn('overflow-hidden', MENU_SURFACE_CLASS),
      // Host-owned `menu` for a trust prompt; dark mixes the notice lift here, as themes replace --notice-surface.
      security: cn(
        `overflow-hidden ${SECURITY_SURFACE_CLASS} ${MENU_SURFACE_CLASS}`,
        FLOATING_SHADOW,
        'dark:border-popover-foreground/20 dark:bg-[color-mix(in_srgb,var(--foreground)_15%,var(--popover))]'
      ),
      // Opaque floating panel with solid lift and no inner padding, for rich content with sticky headers and scroll fades.
      // Why --foreground: the fill follows a theme's --popover, so text-foreground labels inside must follow its pair.
      panel:
        'overflow-hidden rounded-[10px] border border-panel-border bg-panel-surface p-0 text-popover-foreground [--foreground:var(--popover-foreground)] shadow-[0_22px_52px_rgba(0,0,0,0.16),0_5px_14px_rgba(0,0,0,0.08)] dark:shadow-[0_22px_52px_rgba(0,0,0,0.62),0_5px_14px_rgba(0,0,0,0.38)]'
    }
  }
})

function Popover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger(props: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverAnchor(props: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverClose(props: React.ComponentProps<typeof PopoverPrimitive.Close>) {
  return <PopoverPrimitive.Close data-slot="popover-close" {...props} />
}

/** Find the nearest scrollable element from the wheel target through popover content, inclusive. */
function resolvePopoverScroller(
  target: EventTarget | null,
  content: HTMLElement
): HTMLElement | null {
  let node = target instanceof Node ? target : null
  while (node && node !== content.parentNode) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') {
        return node
      }
    }
    node = node.parentNode
  }
  return null
}

function handlePopoverWheel(event: WheelEvent, content: HTMLDivElement): void {
  if (
    event.defaultPrevented ||
    consumerPreventedWheelEvents.has(event) ||
    !(event.target instanceof Node) ||
    !content.contains(event.target)
  ) {
    return
  }

  // Keep shim opt-in separate from popover-scroll-content, which also imposes overflow and max-height.
  if (
    !content.classList.contains('popover-scroll-content') &&
    !content.classList.contains('popover-wheel-scroll')
  ) {
    return
  }

  const el = resolvePopoverScroller(event.target, content)
  if (!el) {
    return
  }

  const delta = getWheelScrollDeltaY(event, el.clientHeight)
  const maxScrollTop = el.scrollHeight - el.clientHeight
  const nextScrollTop = Math.max(0, Math.min(maxScrollTop, el.scrollTop + delta))

  // Why: Radix dialog scroll-lock swallows native wheel scrolling in portaled popovers.
  if (nextScrollTop !== el.scrollTop) {
    event.preventDefault()
    el.scrollTop = nextScrollTop
  }
}

type PopoverContentRef = React.ComponentProps<typeof PopoverPrimitive.Content>['ref']

function attachPopoverContent(
  content: HTMLDivElement,
  portalContainer: HTMLElement | null | undefined,
  forwardedRef: PopoverContentRef | undefined
): () => void {
  // React delegates portal events here first, preserving onWheel-before-shim ordering.
  const wheelTarget = portalContainer ?? content.ownerDocument.body
  const handleWheel = (event: WheelEvent): void => handlePopoverWheel(event, content)
  wheelTarget.addEventListener('wheel', handleWheel, { passive: false })

  const refCleanup = typeof forwardedRef === 'function' ? forwardedRef(content) : undefined
  if (forwardedRef && typeof forwardedRef !== 'function') {
    forwardedRef.current = content
  }

  return () => {
    wheelTarget.removeEventListener('wheel', handleWheel)
    if (typeof refCleanup === 'function') {
      refCleanup()
    } else if (typeof forwardedRef === 'function') {
      forwardedRef(null)
    } else if (forwardedRef) {
      forwardedRef.current = null
    }
  }
}

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  scrollable = false,
  wheelScroll = false,
  portalContainer,
  style,
  onWheel,
  onWheelCapture,
  ref: forwardedRef,
  tone = 'default',
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  portalContainer?: HTMLElement | null
  /** Scroll the popover surface itself. Use wheelScroll for a nested scroller. */
  scrollable?: boolean
  wheelScroll?: boolean
  /** `inverted` styles callouts. `menu` matches dropdown menus for search pickers. */
  tone?: PopoverTone
}) {
  const container = usePortalContainer(portalContainer)
  const handleConsumerWheel = React.useCallback(
    (event: React.WheelEvent<HTMLDivElement>): void => {
      onWheel?.(event)
      if (event.defaultPrevented) {
        consumerPreventedWheelEvents.add(event.nativeEvent)
      }
    },
    [onWheel]
  )
  const handleConsumerWheelCapture = React.useCallback(
    (event: React.WheelEvent<HTMLDivElement>): void => {
      onWheelCapture?.(event)
      if (event.defaultPrevented) {
        consumerPreventedWheelEvents.add(event.nativeEvent)
      }
    },
    [onWheelCapture]
  )

  const setContentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        return attachPopoverContent(node, container, forwardedRef)
      }
      if (typeof forwardedRef === 'function') {
        forwardedRef(null)
      } else if (forwardedRef) {
        forwardedRef.current = null
      }
      return undefined
    },
    [forwardedRef, container]
  )

  const { ref: focusScopeRef, scope } = useOverlayFocusScope(setContentRef)
  const { ref: initialFocusRingRef, ...initialFocusRingHandlers } = useSuppressInitialFocusRing({
    onKeyDownCapture: props.onKeyDownCapture,
    onBlurCapture: props.onBlurCapture
  })
  const contentRef = useComposedRefs(focusScopeRef, initialFocusRingRef)

  // Context providers hide the exit animation from the outer Radix portal. Let Content own it.
  const ContentPortal = tone === 'translucent' ? Portal : PopoverPrimitive.Portal
  return (
    <PortalContainerContext value={container}>
      <ContentPortal
        container={container ?? undefined}
        {...(tone === 'translucent' ? { asChild: true } : {})}
      >
        <OverlayFocusScope value={scope}>
          <PopoverLayerContext value>
            <PopoverPrimitive.Content
              data-slot="popover-content"
              align={align}
              sideOffset={sideOffset}
              // Match dropdown surface/border/shadow tokens so popovers remain distinct from the dark canvas.
              className={cn(
                'z-[60] outline-none',
                tone === 'translucent'
                  ? TRANSLUCENT_MENU_MOTION
                  : 'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
                popoverToneVariants({ tone }),
                scrollable && 'popover-scroll-content',
                wheelScroll && 'popover-wheel-scroll',
                className
              )}
              ref={contentRef}
              // Disable native dragging: titlebar drag regions intercept overlapping popover clicks regardless of z-index.
              style={
                {
                  ...style,
                  WebkitAppRegion: 'no-drag'
                } as React.CSSProperties
              }
              onWheel={handleConsumerWheel}
              onWheelCapture={handleConsumerWheelCapture}
              {...props}
              {...initialFocusRingHandlers}
              onCloseAutoFocus={(event) =>
                handleOverlayCloseAutoFocus(event, props.onCloseAutoFocus)
              }
              onFocusOutside={ignoreAgentInputFocusOutside(props.onFocusOutside)}
              onInteractOutside={ignoreAgentInputFocusOutside(props.onInteractOutside)}
              onEscapeKeyDown={(event) => handleImeOverlayEscape(event, props.onEscapeKeyDown)}
            />
          </PopoverLayerContext>
        </OverlayFocusScope>
      </ContentPortal>
    </PortalContainerContext>
  )
}

function PopoverArrow({
  className,
  style,
  tone = 'default',
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Arrow> & { tone?: PopoverTone }) {
  return (
    <PopoverPrimitive.Arrow
      data-slot="popover-arrow"
      className={cn(
        tone === 'inverted' ? 'fill-foreground' : 'fill-popover',
        '!visible block overflow-visible',
        className
      )}
      style={{ visibility: 'visible', ...style }}
      {...props}
    />
  )
}

export { Popover, PopoverAnchor, PopoverArrow, PopoverClose, PopoverContent, PopoverTrigger }
