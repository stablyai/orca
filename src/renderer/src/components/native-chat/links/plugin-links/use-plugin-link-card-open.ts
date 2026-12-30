import { useEffect, useRef, useState } from 'react'

const OPEN_DELAY_MS = 350
const CLOSE_DELAY_MS = 150

/**
 * When the plugin link's card is open. A popover and not a hover card, whose buttons Radix takes
 * out of the tab order: hover and keyboard focus open it, neither moves focus into it, Tab from the
 * link does, and Escape brings focus back.
 */
export function usePluginLinkCardOpen(onOpening: (link: DOMRect | undefined) => void) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLAnchorElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pointerInside = useRef(false)
  /** A click or a context menu on the link keeps the card away until the pointer or focus leaves. */
  const blocked = useRef(false)
  const returnFocus = useRef(false)
  const suppressFocusOpen = useRef(false)

  useEffect(() => () => clearTimeout(timer.current), [])

  const cancel = (): void => clearTimeout(timer.current)
  const close = (): void => {
    cancel()
    pointerInside.current = false
    setOpen(false)
  }
  const openSoon = (): void => {
    cancel()
    if (!open && !blocked.current) {
      timer.current = setTimeout(() => {
        onOpening(anchor.current?.getBoundingClientRect())
        setOpen(true)
      }, OPEN_DELAY_MS)
    }
  }
  const closeSoon = (): void => {
    cancel()
    timer.current = setTimeout(() => {
      const selection = document.getSelection()
      const selecting =
        selection && !selection.isCollapsed && content.current?.contains(selection.anchorNode)
      if (
        !pointerInside.current &&
        !selecting &&
        !content.current?.contains(document.activeElement)
      ) {
        close()
      }
    }, CLOSE_DELAY_MS)
  }
  const pointer = (event: React.PointerEvent, inside: boolean): void => {
    if (event.pointerType === 'touch') {
      return
    }
    pointerInside.current = inside
    if (inside) {
      openSoon()
    } else {
      blocked.current = false
      closeSoon()
    }
  }
  const dismiss = (): void => {
    blocked.current = true
    close()
  }
  const focusLink = (): void => {
    suppressFocusOpen.current = true
    anchor.current?.focus({ preventScroll: true })
    suppressFocusOpen.current = false
  }

  return {
    open,
    anchorRef: anchor,
    contentRef: content,
    /** Call before the card goes away on its own, so focus inside it is not dropped. */
    keepFocus: (): void => {
      if (content.current?.contains(document.activeElement)) {
        focusLink()
      }
    },
    onOpenChange: (next: boolean): void => {
      if (!next) {
        close()
      }
    },
    linkProps: {
      'aria-haspopup': 'dialog' as const,
      'aria-expanded': open,
      onPointerEnter: (event: React.PointerEvent) => pointer(event, true),
      onPointerLeave: (event: React.PointerEvent) => pointer(event, false),
      onPointerDown: dismiss,
      onContextMenu: dismiss,
      onFocus: (event: React.FocusEvent) => {
        // Only keyboard focus previews: a click, or focus put back by Escape, must not.
        if (!suppressFocusOpen.current && event.target.matches(':focus-visible')) {
          openSoon()
        }
      },
      onBlur: () => {
        blocked.current = false
        closeSoon()
      }
    },
    /** True when Tab from the link went to a button in the open card. */
    tabIntoCard: (event: React.KeyboardEvent): boolean => {
      const button =
        event.key === 'Tab' && !event.shiftKey && open
          ? content.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
          : null
      if (!button) {
        return false
      }
      event.preventDefault()
      cancel()
      button.focus()
      return true
    },
    contentProps: {
      onPointerEnter: (event: React.PointerEvent) => pointer(event, true),
      onPointerLeave: (event: React.PointerEvent) => pointer(event, false),
      onBlur: (event: React.FocusEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          closeSoon()
        }
      },
      // A button pressed by keyboard is disabled until the answer: hold focus on the card.
      onClickCapture: (event: React.MouseEvent) => {
        if (event.detail === 0) {
          content.current?.focus({ preventScroll: true })
        }
      },
      // The link is the card's anchor, not a Radix trigger, so it counts as outside.
      onInteractOutside: (event: { target: EventTarget | null; preventDefault: () => void }) => {
        if (event.target instanceof Node && anchor.current?.contains(event.target)) {
          event.preventDefault()
        }
      },
      onEscapeKeyDown: () => {
        returnFocus.current = Boolean(content.current?.contains(document.activeElement))
      },
      onOpenAutoFocus: (event: Event) => event.preventDefault(),
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault()
        if (returnFocus.current) {
          returnFocus.current = false
          focusLink()
        }
      }
    }
  }
}
