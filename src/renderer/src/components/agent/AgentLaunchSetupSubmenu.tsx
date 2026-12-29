import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { submenuArrowLeftOwnedByTarget } from './agent-launch-submenu-keys'
import { ChevronRight } from 'lucide-react'
import { autoUpdate } from '@floating-ui/dom'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'

// Long enough that a pointer crossing the rows builds no card, short enough to feel immediate.
const HOVER_OPEN_MS = 100
const CROSS_ROW_MS = 300
// A card that follows another within this time takes its place, so it skips the opening fade.
const SWAP_MS = 120
let lastClosedAt = -Infinity

export function AgentLaunchSetupSubmenu({
  open,
  onOpenChange,
  renderAnchor,
  disabled,
  label,
  returnFocus,
  onHoverIntent,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  renderAnchor: (trigger: ReactElement) => ReactElement
  disabled?: boolean
  label: string
  /** Caller owns keyboard focus (a search input): closing returns it there. */
  returnFocus?: () => void
  /** The pointer reached the arrow; the panel opens if it stays. */
  onHoverIntent?: () => void
  children: (autoFocus: boolean) => ReactNode
}) {
  const trigger = useRef<HTMLDivElement>(null)
  const segment = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [sideOffset, setSideOffset] = useState(4)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const anchor = trigger.current
    if (!anchor) {
      return
    }
    const measure = () => {
      const rect = anchor.getBoundingClientRect()
      const viewport = document.documentElement.clientWidth
      const space = Math.max(rect.left - 8, viewport - rect.right - 8)
      const width = Math.min(448, viewport - 16)
      setSideOffset(Math.min(4, space - width))
    }
    const stop = autoUpdate(anchor, null, measure, { animationFrame: false })
    const observer = new ResizeObserver(measure)
    observer.observe(document.documentElement)
    return () => {
      stop()
      observer.disconnect()
    }
  }, [open])
  const [swapped, setSwapped] = useState(false)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    setSwapped(performance.now() - lastClosedAt < SWAP_MS)
    return () => {
      lastClosedAt = performance.now()
    }
  }, [open])
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const cancelHover = () => {
    clearTimeout(hoverTimer.current)
    hoverTimer.current = undefined
  }
  useEffect(() => cancelHover, [disabled, open])
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    const closed = wasOpen.current && !open
    wasOpen.current = open
    const active = document.activeElement
    // Why: a close the caller drives (hover grace, another row) unmounts a focused panel; keep typing in the caller's input.
    if (
      closed &&
      returnFocus &&
      (!active || active === document.body || content.current?.contains(active))
    ) {
      returnFocus()
    }
  }, [open, returnFocus])
  const [focusPanel, setFocusPanel] = useState(true)
  const segmentRelease = useRef(false)
  const focusPrompt = () =>
    content.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({
      preventScroll: true
    })
  const openExplicitly = () => {
    cancelHover()
    setFocusPanel(true)
    onOpenChange(true)
    focusPrompt()
  }
  const close = (target: 'row' | 'segment') => {
    onOpenChange(false)
    if (returnFocus) {
      returnFocus()
    } else {
      ;(target === 'row' ? trigger.current : segment.current)?.focus()
    }
  }
  return (
    <DropdownMenuSub
      open={open}
      onOpenChange={(next) => {
        // Opening is explicit; Radix still owns pointer grace, focus, and dismissal.
        if (!next) {
          onOpenChange(false)
        }
      }}
    >
      <DropdownMenuSubTrigger
        asChild
        hideChevron
        ref={trigger}
        variant="launch-row"
        disabled={disabled}
        onPointerEnter={() => {
          const crossing = open && hoverTimer.current !== undefined
          cancelHover()
          // The crossed row took the caret; an open row's pointer moves never hand it back.
          if (crossing) {
            ;(focusPanel ? focusPrompt : returnFocus)?.()
          }
        }}
        onPointerMove={(event) => {
          // An open panel keeps the caret while the pointer rests on its own row.
          if (open || (event.target instanceof Node && segment.current?.contains(event.target))) {
            event.preventDefault()
          }
        }}
        onPointerDownCapture={() => {
          segmentRelease.current = false
        }}
        onPointerUpCapture={(event) => {
          segmentRelease.current =
            event.target instanceof Node && !!segment.current?.contains(event.target)
        }}
        onClickCapture={(event) => {
          if (segmentRelease.current && event.target === event.currentTarget) {
            event.preventDefault()
            event.stopPropagation()
          }
          segmentRelease.current = false
        }}
        onKeyDownCapture={() => {
          segmentRelease.current = false
        }}
        onKeyDown={(event) => {
          if (!disabled && event.key === 'ArrowRight') {
            event.preventDefault()
            openExplicitly()
          }
        }}
      >
        {renderAnchor(
          <Button
            ref={segment}
            variant="menu-segment-flush"
            size="icon"
            // Why: stretch to the row so compact omnibox rows keep their height.
            className="h-auto min-h-6 self-stretch"
            type="button"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            // Why move, not enter: like Radix's sub-trigger, rows shifting under a resting pointer must not open setup.
            onPointerMove={(event) => {
              if (
                !disabled &&
                event.pointerType === 'mouse' &&
                !open &&
                hoverTimer.current === undefined
              ) {
                onHoverIntent?.()
                hoverTimer.current = setTimeout(() => {
                  hoverTimer.current = undefined
                  setFocusPanel(!returnFocus)
                  onOpenChange(true)
                }, HOVER_OPEN_MS)
              }
            }}
            onPointerLeave={cancelHover}
            onPointerUp={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              trigger.current?.focus()
              openExplicitly()
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'ArrowRight') {
                event.preventDefault()
                event.currentTarget.click()
              } else if (['ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                trigger.current?.focus()
                if (event.key !== 'ArrowLeft') {
                  trigger.current?.dispatchEvent(
                    new window.KeyboardEvent('keydown', { key: event.key, bubbles: true })
                  )
                }
              }
            }}
          >
            <ChevronRight className="size-3.5 text-current" />
          </Button>
        )}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        ref={content}
        aria-label={label}
        aria-labelledby={undefined}
        sideOffset={sideOffset}
        collisionPadding={8}
        variant="picker"
        skipOpenAnimation={swapped}
        className="flex w-112 min-w-0 max-w-[calc(100vw-1rem)] max-h-(--radix-dropdown-menu-content-available-height) flex-col"
        onFocusCapture={(event) => {
          if (event.target !== event.currentTarget) {
            return
          }
          if (!focusPanel && returnFocus) {
            returnFocus()
          } else {
            focusPrompt()
          }
        }}
        // Crossing the row on the way here hands focus to the menu; take it back for the prompt.
        onPointerEnter={() => {
          cancelHover()
          const active = document.activeElement
          const menu = trigger.current?.closest('[data-slot="dropdown-menu-content"]')
          if (!focusPanel || !active || active === document.body || menu?.contains(active)) {
            setFocusPanel(true)
            focusPrompt()
          }
        }}
        onClick={(event) => event.stopPropagation()}
        onFocusOutside={(event) => {
          const row = trigger.current?.closest('[data-agent-launch-row]')
          const menu = trigger.current?.closest('[data-slot="dropdown-menu-content"]')
          if (returnFocus && event.target === menu) {
            // Radix focuses the root menu when the pointer leaves the row; keep typing where it was.
            const previous = event.detail.originalEvent.relatedTarget
            if (previous instanceof HTMLElement && content.current?.contains(previous)) {
              previous.focus({ preventScroll: true })
            } else {
              returnFocus()
            }
          }
          // Nested option menus and pointer grace may move focus outside this portal.
          if (
            event.target instanceof Element &&
            event.target.closest('[role="menuitem"]') &&
            menu?.contains(event.target) &&
            !row?.contains(event.target)
          ) {
            // Keeping the caret on our row hides leftward motion from Radix. Give the
            // pointer time to cross a sibling on the way to a left-opening panel.
            if (content.current?.dataset.side !== 'left' || !event.target.matches(':hover')) {
              return
            }
            if (hoverTimer.current === undefined) {
              hoverTimer.current = setTimeout(() => onOpenChange(false), CROSS_ROW_MS)
            }
          }
          event.preventDefault()
        }}
        onKeyDownCapture={(event) => {
          const target = event.target
          if (
            event.key === 'ArrowLeft' &&
            !event.nativeEvent.isComposing &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            target instanceof Element &&
            target.closest('[role="menu"]') === event.currentTarget &&
            !submenuArrowLeftOwnedByTarget(target)
          ) {
            event.preventDefault()
            event.stopPropagation()
            close('row')
          }
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          if (!content.current?.querySelector('[contenteditable][aria-expanded="true"]')) {
            close('segment')
          }
        }}
      >
        {children(focusPanel)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
