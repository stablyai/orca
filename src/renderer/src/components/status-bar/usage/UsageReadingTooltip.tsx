import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'

const OPEN_DELAY_MS = 100
const REOPEN_WINDOW_MS = 300

const UsageReadingSurfaceContext = createContext(false)

/** Whether a UsageReadingTooltip shows this element's reading; chat and Settings have none. */
export function useUsageReadingSurface(): boolean {
  return useContext(UsageReadingSurfaceContext)
}

/** A line's hover text: the shared tooltip inside its surface, the browser title elsewhere. */
export function usageReadingProps(
  inSurface: boolean,
  reading: string | undefined,
  title: string | undefined
): { title?: string; 'data-usage-reading'?: string } {
  return inSurface ? { 'data-usage-reading': reading } : { title }
}

type ReadingTip = {
  text: string
  side: 'top' | 'right'
  rect: { left: number; top: number; width: number; height: number }
}

function hoverTip(line: HTMLElement): ReadingTip {
  const { left, width } = (line.querySelector('[data-usage-bar]') ?? line).getBoundingClientRect()
  const { top, height } = line.getBoundingClientRect()
  const text = line.dataset.usageReading ?? ''
  return { text, side: 'top', rect: { left, top, width, height } }
}

/** Every reading a focused row or the status bar button holds, one per line. */
function focusTip(element: HTMLElement): ReadingTip | null {
  const isTrigger = element.matches('[data-usage-trigger]')
  if (!isTrigger && !element.matches('[role=menuitem]')) {
    return null
  }
  const text = [
    element,
    ...element.querySelectorAll<HTMLElement>('[data-usage-reading],[data-usage-focus-reading]')
  ]
    .map(({ dataset }) => dataset.usageFocusReading ?? dataset.usageReading)
    .filter(Boolean)
    .join('\n')
  const { left, top, width, height } = element.getBoundingClientRect()
  return text
    ? {
        text,
        side: isTrigger ? 'top' : 'right',
        rect: { left, top, width, height }
      }
    : null
}

/**
 * One tooltip for a whole usage surface: elements only carry `data-usage-reading`. React events
 * bubble through portals, so the popovers opened from the status bar are covered too.
 */
export function UsageReadingTooltip({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const [tip, setTip] = useState<ReadingTip | null>(null)
  const target = useRef<HTMLElement | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const shown = useRef(false)
  const hiddenAt = useRef(Number.NEGATIVE_INFINITY)
  const pointerActive = useRef(false)

  const show = (next: ReadingTip): void => {
    shown.current = true
    setTip(next)
  }
  const hide = (): void => {
    window.clearTimeout(timer.current)
    if (shown.current) {
      hiddenAt.current = performance.now()
    }
    shown.current = false
    target.current = null
    setTip(null)
  }

  const onPointerMove = (event: React.PointerEvent): void => {
    if (event.pointerType === 'touch') {
      return
    }
    pointerActive.current = true
    const line =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-usage-reading]')
        : null
    if (line === target.current) {
      return
    }
    if (!line) {
      hide()
      return
    }
    window.clearTimeout(timer.current)
    target.current = line
    if (shown.current || performance.now() - hiddenAt.current < REOPEN_WINDOW_MS) {
      show(hoverTip(line))
      return
    }
    timer.current = window.setTimeout(() => {
      if (line.isConnected) {
        show(hoverTip(line))
      }
    }, OPEN_DELAY_MS)
  }

  const onFocus = (event: React.FocusEvent<HTMLElement>): void => {
    // Why pointerActive: menus focus the row under a moving pointer, which is not keyboard focus.
    if (pointerActive.current || !isKeyboardOrVirtualFocus()) {
      return
    }
    const element = event.target
    const from = event.relatedTarget
    // Why: a closing menu hands focus back to the button; one Escape must leave nothing open.
    const returned =
      element.matches('[data-usage-trigger]') &&
      (!(from instanceof Element) || from.closest('[role=menu]') !== null)
    const next = returned ? null : focusTip(element)
    hide()
    if (next) {
      target.current = element
      show(next)
    }
  }

  const onScroll = (): void => {
    // Why: arrow keys scroll long lists after moving focus, so a focused row's tooltip follows it.
    const next = tip?.side === 'right' && target.current ? focusTip(target.current) : null
    if (next) {
      show(next)
    } else {
      hide()
    }
  }

  const open = tip !== null
  useEffect(() => {
    if (!open) {
      return
    }
    // Why before Radix sees it: an open tooltip would swallow the Escape meant for the menu.
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        flushSync(() => {
          shown.current = false
          target.current = null
          setTip(null)
        })
      }
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [open])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  return (
    <UsageReadingSurfaceContext value>
      <div
        className="contents"
        onPointerMoveCapture={onPointerMove}
        onPointerLeave={() => {
          pointerActive.current = false
          hide()
        }}
        onPointerDownCapture={hide}
        onKeyDownCapture={() => {
          pointerActive.current = false
        }}
        onFocus={onFocus}
        onScrollCapture={onScroll}
      >
        {children}
        {tip ? (
          <Tooltip
            open
            onOpenChange={(next) => {
              if (!next) {
                hide()
              }
            }}
          >
            <TooltipTrigger asChild>
              <span aria-hidden="true" className="pointer-events-none fixed" style={tip.rect} />
            </TooltipTrigger>
            <TooltipContent
              side={tip.side}
              sideOffset={tip.side === 'right' ? 6 : 0}
              className="whitespace-pre-line"
            >
              {tip.text}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </UsageReadingSurfaceContext>
  )
}
