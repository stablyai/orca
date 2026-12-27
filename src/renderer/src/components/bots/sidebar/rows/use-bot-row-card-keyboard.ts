// Radix keeps a hover card's controls out of the Tab order. Where a row's card has some (an item's quick
// replies and its PR and issue chips), Tab from the row goes into them, and Tab or Shift+Tab past either
// end comes back.
import { useCallback, useRef } from 'react'
import { plainTab } from '../../items/list/bot-item-row-tab-stops'
import type { useBotRowCardPlacement } from './use-bot-row-card-placement'

const CONTROLS = 'button:not(:disabled), a[href]'

export function useBotRowCardKeyboard({
  close: closeCard,
  nodes,
  settle,
  root,
  trigger,
  content
}: ReturnType<typeof useBotRowCardPlacement>) {
  // The act closing the card, when it is one; a pointer merely leaving is not.
  const dismissal = useRef<'escape' | 'press' | null>(null)
  const returning = useRef(false)
  const inCard = (node: EventTarget | null): boolean =>
    node instanceof Node && Boolean(nodes.card.current?.contains(node))
  // An inert control (a question step not shown) cannot take focus, so Tab would stall on it.
  const controls = (): HTMLElement[] =>
    [...(nodes.card.current?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])].filter(
      (control) => !control.closest('[inert]')
    )
  const toRow = (options?: FocusOptions): void => {
    returning.current = true
    nodes.trigger.current?.focus(options)
    returning.current = false
  }
  // Offline the title is disabled and takes no focus, so the row around it does. Not part of toRow:
  // the card's onFocus goes through the title and back, which would loop on a focusable row.
  const backToRow = (options?: FocusOptions): void => {
    toRow(options)
    const title = nodes.trigger.current
    const row = title?.matches(':disabled') && title.closest<HTMLElement>('[data-bot-item]')
    if (row) {
      const drop = (event: FocusEvent): void => {
        // A window losing focus blurs the row too, which keeps it.
        if (document.activeElement !== row) {
          row.removeAttribute('tabindex')
          row.removeEventListener('blur', drop)
          // Else a card left open by the host dropping would stay after focus moves on.
          if (event.relatedTarget && !inCard(event.relatedTarget)) {
            closeCard()
          }
        }
      }
      row.tabIndex = -1
      row.addEventListener('blur', drop)
      row.focus(options)
    }
  }
  const { trigger: rowNode, card: cardNode } = nodes
  // The card's own close (an answer sent from it) hands focus back to the row, as Escape does.
  const close = useCallback((): void => {
    if (cardNode.current?.contains(document.activeElement)) {
      returning.current = true
      rowNode.current?.focus()
      returning.current = false
    }
    closeCard()
  }, [closeCard, cardNode, rowNode])
  return {
    close,
    root: {
      open: root.open,
      onOpenChange: (next: boolean): void => {
        const by = dismissal.current
        dismissal.current = null
        if (!next && inCard(document.activeElement)) {
          // Focus in the card, from keys or a click, holds it open; Escape or a press elsewhere closes it.
          if (!by) {
            return
          }
          if (by === 'escape') {
            backToRow()
          }
        }
        root.onOpenChange(next)
      }
    },
    trigger: {
      ...trigger,
      onPointerDown: (): void => {
        dismissal.current = 'press'
      },
      onContextMenu: (): void => {
        dismissal.current = 'press'
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>): void => {
        const first = root.open && plainTab(event) && !event.shiftKey ? controls()[0] : undefined
        if (first) {
          event.preventDefault()
          first.focus()
        }
      },
      // Back from the card: focusing the row must not open it again after Escape.
      onFocus: (event: React.FocusEvent): void => {
        if (returning.current) {
          event.preventDefault()
        }
      },
      // Into its card: the card stays, and the list still counts focus as on this row.
      onBlur: (event: React.FocusEvent): void => {
        if (inCard(event.relatedTarget)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }
    },
    content: {
      ...content,
      onEscapeKeyDown: (): void => {
        dismissal.current = 'escape'
        content.onEscapeKeyDown()
      },
      onPointerDownOutside: (): void => {
        dismissal.current = 'press'
        content.onPointerDownOutside()
      },
      // The card is portaled, so React would hand its keys and focus on to the row's list.
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>): void => {
        event.stopPropagation()
        if (!plainTab(event)) {
          return
        }
        const all = controls()
        const at = event.target instanceof HTMLElement ? all.indexOf(event.target) : -1
        const next = all[at + (event.shiftKey ? -1 : 1)]
        if (next) {
          event.preventDefault()
          next.focus()
          return
        }
        // Shift+Tab before the first lands on the row; past the last, the browser's Tab goes on from it.
        if (event.shiftKey) {
          event.preventDefault()
        }
        backToRow()
      },
      onFocus: (event: React.FocusEvent): void => {
        event.stopPropagation()
        // A pointer still tracked on its way here would close the card under focus at its next stray move.
        settle()
        // A click lands in the card without passing the row, whose focus its list records and keeps
        // drawn: take focus through the row, as Tab does, and back.
        const from = event.relatedTarget
        if (
          from !== nodes.trigger.current &&
          !inCard(from) &&
          event.target instanceof HTMLElement
        ) {
          const control = event.target
          toRow({ preventScroll: true })
          control.focus({ preventScroll: true })
        }
      },
      onBlur: (event: React.FocusEvent): void => {
        const to = event.relatedTarget
        // Within the card, back to the row, or only the window losing focus: still on this row.
        if (inCard(to) || to === nodes.trigger.current || document.activeElement === event.target) {
          event.stopPropagation()
          return
        }
        // Chromium drops focus from a control that turns disabled or inert (a picked reply): keep it on the row.
        if (
          !to &&
          event.target instanceof Element &&
          event.target.matches(':disabled, [inert] *')
        ) {
          event.stopPropagation()
          backToRow({ preventScroll: true })
          return
        }
        // Focus left for elsewhere: the row's list hears it, as for a blur of the row itself.
        if (to) {
          root.onOpenChange(false)
        }
      }
    }
  }
}
