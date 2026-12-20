// Interactive row hover card: keeps BotRowHoverCard's hover timing, placement, and grace corridor,
// while rendering inside a Popover so keyboard focus can enter, Tab through options, and Escape back.
import { useEffect, useRef } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useBotRowCardPlacement } from './use-bot-row-card-placement'

const OPEN_DELAY_MS = 400
const CLOSE_DELAY_MS = 80
const CARD_CLASS = 'max-h-(--radix-popover-content-available-height) w-64 overflow-y-auto'
const CARD_BODY_CLASS = 'p-2.5 text-xs leading-4 [overflow-wrap:anywhere]'

function firstCardControl(card: HTMLElement | null): HTMLElement | null {
  return (
    card?.querySelector<HTMLElement>(
      '[data-step-active="true"] button:not(:disabled), button:not(:disabled)'
    ) ?? null
  )
}

export function BotRowInteractiveCard({
  card,
  children
}: {
  card: React.ReactNode | ((controls: { close: () => void }) => React.ReactNode)
  children: React.ReactElement
}): React.JSX.Element {
  const placement = useBotRowCardPlacement()
  const triggerRef = useRef<HTMLElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)
  const focusCardOnOpen = useRef(false)
  const suppressFocusOpen = useRef(false)
  const pointerBlocked = useRef(false)

  const clearTimers = (): void => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current)
      openTimer.current = null
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  useEffect(() => clearTimers, [])

  const scheduleClose = (): void => {
    clearTimers()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      if (!cardRef.current?.contains(document.activeElement)) {
        placement.root.onOpenChange(false)
      }
    }, CLOSE_DELAY_MS)
  }

  const closeIfFocusLeft = (): void => {
    queueMicrotask(() => {
      const active = document.activeElement
      if (
        active instanceof Node &&
        (cardRef.current?.contains(active) || triggerRef.current?.contains(active))
      ) {
        return
      }
      clearTimers()
      placement.close()
    })
  }

  const closeAndReturnFocus = (): void => {
    clearTimers()
    suppressFocusOpen.current = true
    placement.close()
    triggerRef.current?.focus({ preventScroll: true })
    queueMicrotask(() => {
      suppressFocusOpen.current = false
    })
  }

  const composedTriggerRef = useComposedRefs(placement.trigger.ref, triggerRef)
  const composedCardRef = useComposedRefs(placement.content.ref, cardRef)
  const { open } = placement.root

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimers()
        placement.root.onOpenChange(next)
      }}
    >
      <PopoverAnchor
        asChild
        ref={composedTriggerRef}
        data-slot="hover-card-trigger"
        data-state={open ? 'open' : 'closed'}
        onPointerEnter={() => {
          clearTimers()
          placement.trigger.onPointerEnter()
          if (!pointerBlocked.current && !open) {
            openTimer.current = window.setTimeout(() => {
              openTimer.current = null
              focusCardOnOpen.current = false
              placement.root.onOpenChange(true)
            }, OPEN_DELAY_MS)
          }
        }}
        onPointerLeave={(event) => {
          clearTimers()
          pointerBlocked.current = false
          placement.trigger.onPointerLeave(event)
          if (open) {
            scheduleClose()
          }
        }}
        onPointerDown={() => {
          clearTimers()
          pointerBlocked.current = true
          placement.close()
        }}
        onContextMenu={() => {
          clearTimers()
          pointerBlocked.current = true
          placement.close()
        }}
        onFocus={(event) => {
          if (suppressFocusOpen.current) {
            suppressFocusOpen.current = false
            return
          }
          if (event.target instanceof Element && event.target.matches(':focus-visible')) {
            clearTimers()
            focusCardOnOpen.current = false
            placement.root.onOpenChange(true)
          }
        }}
        onBlur={(event) => {
          pointerBlocked.current = false
          clearTimers()
          if (
            event.relatedTarget instanceof Node &&
            cardRef.current?.contains(event.relatedTarget)
          ) {
            return
          }
          if (open) {
            closeIfFocusLeft()
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'ArrowLeft' &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            event.preventDefault()
            clearTimers()
            const target = firstCardControl(cardRef.current)
            if (open && target) {
              target.focus({ preventScroll: true })
            } else {
              focusCardOnOpen.current = true
              placement.root.onOpenChange(true)
            }
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            clearTimers()
            placement.close()
          }
        }}
      >
        {children}
      </PopoverAnchor>
      <PopoverContent
        {...placement.content}
        ref={composedCardRef}
        className={CARD_CLASS}
        onPointerEnter={() => {
          clearTimers()
          placement.content.onPointerEnter()
        }}
        onPointerLeave={scheduleClose}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (focusCardOnOpen.current) {
            focusCardOnOpen.current = false
            firstCardControl(cardRef.current)?.focus({ preventScroll: true })
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (cardRef.current?.contains(document.activeElement)) {
            suppressFocusOpen.current = true
            triggerRef.current?.focus({ preventScroll: true })
            queueMicrotask(() => {
              suppressFocusOpen.current = false
            })
          }
        }}
        onFocusOutside={(event) => {
          if (event.target instanceof Node && triggerRef.current?.contains(event.target)) {
            event.preventDefault()
          }
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          placement.content.onEscapeKeyDown()
          closeAndReturnFocus()
        }}
        onPointerDownOutside={() => {
          clearTimers()
          placement.content.onPointerDownOutside()
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'ArrowRight' &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            event.preventDefault()
            closeAndReturnFocus()
          }
        }}
        onBlur={(event) => {
          const next = event.relatedTarget
          if (
            next instanceof Node &&
            (cardRef.current?.contains(next) || triggerRef.current?.contains(next))
          ) {
            return
          }
          closeIfFocusLeft()
        }}
      >
        <div className={CARD_BODY_CLASS}>
          {typeof card === 'function' ? card({ close: placement.close }) : card}
        </div>
      </PopoverContent>
    </Popover>
  )
}
