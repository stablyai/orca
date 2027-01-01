import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { cn } from '@/lib/class-names'
import { handleModelPickerSetupEnter } from '../AgentModelPickerSetup'

const CARD_ALIGN_OFFSET = -6
const CARD_VIEWPORT_PADDING = 8
const CARD_SLIDE_TRANSITION =
  'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), opacity 90ms ease-out'
const CARD_FADE_TRANSITION = 'opacity 90ms ease-out'

function syncSetupCardPosition(
  card: HTMLDivElement | null,
  root: HTMLDivElement | null,
  anchor: HTMLDivElement | null,
  wasVisible: RefObject<boolean>,
  animate: boolean
): void {
  const setupEl = card?.querySelector<HTMLElement>('[data-agent-model-setup]')
  if (!card || !root || !anchor || !setupEl || setupEl.childElementCount === 0) {
    wasVisible.current = false
    return
  }
  const rootRect = root.getBoundingClientRect()
  const originTop = card.parentElement?.getBoundingClientRect().top ?? rootRect.top
  // Popper parks both above the window, and can place the card before the menu has settled.
  const settled = rootRect.bottom > 0 && (originTop >= 0 || rootRect.top < 0)
  card.style.opacity = settled ? '' : '0'
  if (!settled) {
    wasVisible.current = false
    return
  }
  const rowRect = anchor.getBoundingClientRect()
  const listRect = root.querySelector('[cmdk-list]')?.getBoundingClientRect()
  const heading = anchor
    .closest('[role="group"][data-jump]')
    ?.querySelector<HTMLElement>('[data-section-heading]')
  const rowTop = listRect
    ? Math.max(
        listRect.top + (heading?.offsetHeight ?? 0),
        Math.min(rowRect.top, listRect.bottom - rowRect.height)
      )
    : rowRect.top
  const cardHeight = card.offsetHeight
  const rawY = rowTop - originTop + CARD_ALIGN_OFFSET
  const minY = CARD_VIEWPORT_PADDING - originTop
  const maxY = window.innerHeight - CARD_VIEWPORT_PADDING - cardHeight - originTop
  // Level with the menu's own bottom edge, unless the card is the taller one.
  const menuY = Math.max(rootRect.top - 1, rootRect.bottom + 1 - cardHeight) - originTop
  const y = Math.round(Math.max(minY, Math.min(rawY, maxY, menuY)))
  const shouldSlide =
    animate && wasVisible.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  card.style.transition = shouldSlide ? CARD_SLIDE_TRANSITION : CARD_FADE_TRANSITION
  card.style.transform = `translate3d(0, ${y}px, 0)`
  wasVisible.current = true
}

/** Places the setup beside the anchor row in a popover, or stacked under the list when narrow. */
export function AgentModelPickerSetupDock({
  beside,
  rootRef,
  anchorRef,
  anchorKey,
  label,
  hasQuery,
  onSide,
  onClose,
  children
}: {
  beside: boolean
  rootRef: RefObject<HTMLDivElement | null>
  anchorRef: RefObject<HTMLDivElement | null>
  anchorKey: string | undefined
  label: string | undefined
  hasQuery: boolean
  /** The side of the list the card landed on. */
  onSide: (side: 'left' | 'right') => void
  onClose: () => void
  children: ReactNode
}): React.JSX.Element | null {
  // Its popover mounts it a commit late, so placing it waits for the element itself.
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const wasVisible = useRef(false)
  useLayoutEffect(() => {
    if (!beside || !card) {
      wasVisible.current = false
      return
    }
    const place = (animate: boolean): void => {
      onSide(card.closest<HTMLElement>('[data-side]')?.dataset.side === 'left' ? 'left' : 'right')
      syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, animate)
    }
    place(true)
    const wrapper = card.closest('[data-radix-popper-content-wrapper]')
    if (!wrapper) {
      return
    }
    // The card is placed against its popper, so it follows each move of it, however late.
    const moved = new MutationObserver(() => place(false))
    moved.observe(wrapper, { attributes: true, attributeFilter: ['style'] })
    return () => moved.disconnect()
  }, [beside, card, rootRef, anchorRef, anchorKey, onSide, children])
  useEffect(() => {
    if (!beside) {
      return
    }
    const list = rootRef.current?.querySelector('[cmdk-list]')
    if (!list) {
      return
    }
    const onScroll = (): void => {
      syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, false)
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    return () => list.removeEventListener('scroll', onScroll)
  }, [beside, card, rootRef, anchorRef])
  if (beside) {
    return (
      <Popover open>
        <PopoverAnchor virtualRef={rootRef} />
        <PopoverContent
          tone="bare"
          side="right"
          align="start"
          sideOffset={5}
          collisionPadding={8}
          className="z-[70] w-52"
          aria-label={label}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onClose)}
          // It is part of the menu, whose first Escape clears the search.
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!hasQuery) {
              onClose()
            }
          }}
        >
          <div
            ref={setCard}
            data-agent-model-setup-card=""
            className={cn(
              'pointer-events-auto w-52 overflow-hidden will-change-transform has-[[data-agent-model-setup]:empty]:pointer-events-none has-[[data-agent-model-setup]:empty]:opacity-0',
              MENU_SURFACE_CLASS,
              'p-0',
              !children && 'pointer-events-none opacity-0'
            )}
          >
            {children}
          </div>
        </PopoverContent>
      </Popover>
    )
  }
  return children ? (
    <div className="shrink-0 border-t border-border has-[[data-agent-model-setup]:empty]:hidden">
      {children}
    </div>
  ) : null
}
