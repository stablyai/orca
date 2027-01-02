import { useEffect, useRef, type PointerEvent, type UIEvent } from 'react'

// Fades whichever rail edge has more agents past it, so an overflowing rail shows it scrolls.
export const markScrollEdges = (rail: HTMLElement) => {
  const above = rail.scrollTop > 1
  const below = rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1
  const fade = above && below ? 'both' : above ? 'top' : below ? 'bottom' : ''
  if (rail.dataset.scrollFade !== fade) {
    rail.dataset.scrollFade = fade
  }
}

/** The rail's edge fade, in px; a revealed agent clears it so its marker and focus ring stay whole. */
const RAIL_FADE = 20

export const revealAgent = (rail: HTMLElement, target: HTMLElement) => {
  const top = target.offsetTop - RAIL_FADE
  const bottom = target.offsetTop + target.offsetHeight + RAIL_FADE
  if (bottom > rail.scrollTop + rail.clientHeight) {
    rail.scrollTop = bottom - rail.clientHeight
  } else if (top < rail.scrollTop) {
    rail.scrollTop = top
  }
  markScrollEdges(rail)
}

// The browsed agent stays in view as the menu settles its height; the user's own scrolling is left alone.
export const bindAgentRailScroll = (rail: HTMLElement | null) => {
  if (!rail) {
    return
  }
  // Once the user scrolls the rail themselves, layout changes keep their offset instead of an agent.
  let userScrolled = false
  let userOffset = 0
  // Why: a resize's clamp also fires scroll; only scrolls at the height the user scrolled at count.
  let userHeight = 0
  // A press on an agent picks it rather than scrolling; only the rail itself (its scrollbar) counts.
  const onUserScroll = (event: Event) => {
    if (event.type !== 'pointerdown' || event.target === rail) {
      userScrolled = true
      userHeight = rail.clientHeight
    }
  }
  const settle = () => {
    // A keyboard-focused agent always stays in view; the browsed one only until the user scrolls.
    const focused = rail.querySelector<HTMLElement>('[role="tab"]:focus')
    const target =
      focused ??
      (userScrolled ? null : rail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))
    if (target) {
      revealAgent(rail, target)
    } else {
      if (userScrolled) {
        // Why: a taller viewport clamps scrollTop; the user's offset comes back when it shrinks.
        rail.scrollTop = userOffset
      }
      markScrollEdges(rail)
    }
  }
  const onScroll = () => {
    if (userScrolled && rail.clientHeight === userHeight) {
      userOffset = rail.scrollTop
    }
    markScrollEdges(rail)
  }
  const userInput = ['wheel', 'touchmove', 'pointerdown'] as const
  rail.addEventListener('scroll', onScroll, { passive: true })
  for (const type of userInput) {
    rail.addEventListener(type, onUserScroll, { passive: true })
  }
  const resized = new ResizeObserver(settle)
  resized.observe(rail)
  // Agents added or removed while the menu is open move the browsed agent and what lies past each edge.
  const rows = new MutationObserver(settle)
  rows.observe(rail, { childList: true })
  return () => {
    resized.disconnect()
    rows.disconnect()
    rail.removeEventListener('scroll', onScroll)
    for (const type of userInput) {
      rail.removeEventListener(type, onUserScroll)
    }
  }
}

const SCROLLBAR_IDLE_MS = 800
const USER_SCROLL_INTENT_MS = 400

/** Keeps a `.scrollbar-sleek` thumb hidden at rest and reveals it only while user-scrolling. */
export function useScrollRevealScrollbar() {
  const state = useRef<{
    intentUntil: number
    dragging: boolean
    timer: ReturnType<typeof setTimeout> | undefined
    target: HTMLElement | null
    release: (() => void) | undefined
  }>({ intentUntil: 0, dragging: false, timer: undefined, target: null, release: undefined })

  useEffect(() => {
    const current = state.current
    return () => {
      clearTimeout(current.timer)
      current.release?.()
      if (current.target) {
        delete current.target.dataset.scrolling
      }
    }
  }, [])

  const scheduleHide = (el: HTMLElement) => {
    clearTimeout(state.current.timer)
    state.current.timer = setTimeout(() => {
      if (!state.current.dragging) {
        delete el.dataset.scrolling
      }
    }, SCROLLBAR_IDLE_MS)
  }

  const markIntent = () => {
    state.current.intentUntil = performance.now() + USER_SCROLL_INTENT_MS
  }

  return {
    'data-scrollbar-on-scroll': '',
    onWheel: markIntent,
    onTouchMove: markIntent,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      // Only a direct press on the scroll container (its scrollbar), not clicking a child row.
      if (event.target !== event.currentTarget) {
        return
      }
      const el = event.currentTarget
      markIntent()
      state.current.dragging = true
      state.current.release?.()
      const endDrag = () => {
        state.current.dragging = false
        state.current.release = undefined
        window.removeEventListener('pointerup', endDrag)
        window.removeEventListener('pointercancel', endDrag)
        if (el.dataset.scrolling === 'true') {
          scheduleHide(el)
        }
      }
      state.current.release = () => {
        window.removeEventListener('pointerup', endDrag)
        window.removeEventListener('pointercancel', endDrag)
      }
      window.addEventListener('pointerup', endDrag, { once: true })
      window.addEventListener('pointercancel', endDrag, { once: true })
    },
    onScroll: (event: UIEvent<HTMLElement>) => {
      const el = event.currentTarget
      // Ignore programmatic scrolls (scrollIntoView on mount/catalog settle) unless user-initiated or mid-glide.
      if (
        !state.current.dragging &&
        el.dataset.scrolling !== 'true' &&
        performance.now() > state.current.intentUntil
      ) {
        return
      }
      state.current.target = el
      el.dataset.scrolling = 'true'
      if (!state.current.dragging) {
        scheduleHide(el)
      }
    }
  }
}
