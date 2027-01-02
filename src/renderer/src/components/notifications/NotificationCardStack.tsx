import { useEffect, useRef, type ReactNode } from 'react'
import {
  NOTIFICATION_CARD_STACK_BOTTOM,
  NOTIFICATION_CARD_STACK_HEIGHT_VAR
} from '@/lib/notifications/notification-card-stack-height'
import {
  registerNotificationCardLayoutVarReader,
  setNotificationCardLayoutVar
} from '@/lib/notifications/notification-card-layout-vars'

// Why: overflow-visible lets card shadows spread without a clipped rectangular box; scrolling activates only when overflowing.
const STACK_STYLE: React.CSSProperties = {
  bottom: NOTIFICATION_CARD_STACK_BOTTOM,
  maxHeight: `calc(100vh - 2.5rem - ${NOTIFICATION_CARD_STACK_BOTTOM})`
}

/** The title to read out for a new card, unless the card speaks for itself. */
function announcedTitle(card: Element): string | null {
  const labelled = card.matches('[role="complementary"][aria-labelledby]')
    ? card
    : card.querySelector('[role="complementary"][aria-labelledby]')
  const headingId = labelled?.getAttribute('aria-labelledby')
  return headingId && !card.querySelector('[role="status"], [role="alert"], [aria-live]')
    ? (document.getElementById(headingId)?.textContent ?? null)
    : null
}

export function NotificationCardStack({ children }: { children: ReactNode }): React.JSX.Element {
  const stackRef = useRef<HTMLDivElement>(null)
  const announcerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const stack = stackRef.current
    if (!stack) {
      return
    }
    const unregister = registerNotificationCardLayoutVarReader(stack)
    // Why publish: toasts share this corner and would otherwise render behind the cards (z-50).
    const publish = (): void => {
      // Cards grow past the top, which scrollHeight leaves out until the box scrolls.
      stack.toggleAttribute(
        'data-overflowing',
        Array.from(stack.children).some((card) => card instanceof HTMLElement && card.offsetTop < 0)
      )
      // Read after the toggle, which changes the padding.
      const height = stack.offsetHeight
      setNotificationCardLayoutVar(
        NOTIFICATION_CARD_STACK_HEIGHT_VAR,
        height > 0 ? `calc(${height}px + 0.5rem)` : null
      )
    }
    publish()
    // Why each card too: once the box hits max-height, a growing card no longer resizes the box.
    const observer = new ResizeObserver(publish)
    observer.observe(stack)
    for (const card of stack.children) {
      observer.observe(card)
    }
    const cardList = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            observer.observe(node)
            const title = announcedTitle(node)
            if (title && announcerRef.current) {
              announcerRef.current.textContent = title
            }
          }
        }
        for (const node of record.removedNodes) {
          if (node instanceof Element) {
            observer.unobserve(node)
          }
        }
      }
      publish()
    })
    cardList.observe(stack, { childList: true })
    window.addEventListener('resize', publish)
    return () => {
      cardList.disconnect()
      observer.disconnect()
      window.removeEventListener('resize', publish)
      setNotificationCardLayoutVar(NOTIFICATION_CARD_STACK_HEIGHT_VAR, null)
      unregister()
    }
  }, [])

  return (
    <>
      {/* Cards take no focus; always mounted, since a region added with its text is often not read. */}
      <div ref={announcerRef} className="sr-only" aria-live="polite" />
      <div
        ref={stackRef}
        style={STACK_STYLE}
        className="notification-card-stack pointer-events-none fixed right-0 z-50 flex empty:hidden w-[calc(360px_+_1.5rem)] sm:w-[calc(360px_+_2rem)] max-w-full flex-col-reverse gap-3 overflow-visible px-3 sm:px-4 scrollbar-sleek data-overflowing:overflow-y-auto data-overflowing:pt-3 [&>*]:pointer-events-auto [&>*]:relative [&>*]:z-[calc(10_-_sibling-index())] [&>*]:shrink-0 max-[480px]:left-0 max-[480px]:w-auto [&_[data-slot=card]]:border-(--notice-border) [&_[data-slot=card]]:shadow-notice"
      >
        {children}
      </div>
    </>
  )
}
