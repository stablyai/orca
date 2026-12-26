import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Hover intent before the edge opens the rail, so sweeping the pointer past the window edge does nothing. */
export const PEEK_OPEN_DELAY_MS = 90
/** Grace after the pointer leaves, so overshooting the rail by a few pixels does not slam it shut. */
export const PEEK_HIDE_DELAY_MS = 320

type IsHeld = (keyboardFocused?: boolean) => boolean

export type AppRailAutoHide = {
  /** The auto-hidden rail is floated back over the content. */
  peeking: boolean
  lipHandlers: Pick<React.HTMLAttributes<HTMLElement>, 'onPointerEnter' | 'onPointerLeave'>
  navHandlers: Pick<React.HTMLAttributes<HTMLElement>, 'onFocusCapture' | 'onBlurCapture'>
}

function keyboardFocusIn(rail: HTMLElement): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && rail.contains(active) && active.matches(':focus-visible')
}

// Why aria-expanded, not data-state: the rail's menu triggers are also tooltip triggers, and Radix lets the tooltip's
// data-state overwrite the menu's, so an open menu's trigger reads data-state="closed".
function railMenuOpen(rail: HTMLElement): boolean {
  return rail.querySelector('[aria-haspopup][aria-expanded="true"]') !== null
}

function clearTimer(timerRef: React.RefObject<number | null>): void {
  if (timerRef.current !== null) {
    window.clearTimeout(timerRef.current)
    timerRef.current = null
  }
}

// The workspace list's hover region also holds the titlebar and a docked rail, which stay put and keep their focus.
function slidingPart(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-floating-workspace-list]') ?? root
}

// A control the pointer clicked keeps focus after the rail slides away; drop it so nothing focused sits off-screen.
function hideRail(rail: HTMLElement, setPeeking: (peeking: boolean) => void): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && slidingPart(rail).contains(active)) {
    active.blur()
  }
  setPeeking(false)
}

// Module-level (refs and a state setter in, nothing captured from a render) so the effect that schedules it needs no
// lint suppression, which would make the React Compiler skip the hook.
function scheduleHide(
  hideTimerRef: React.RefObject<number | null>,
  pointerInsideRef: React.RefObject<boolean>,
  railRef: React.RefObject<HTMLElement | null>,
  setPeeking: (peeking: boolean) => void,
  isHeld: IsHeld = (keyboardFocused) => keyboardFocused === true
): void {
  clearTimer(hideTimerRef)
  hideTimerRef.current = window.setTimeout(() => {
    hideTimerRef.current = null
    const rail = railRef.current
    if (!rail || pointerInsideRef.current) {
      return
    }
    // Menus close by many paths, so re-check on the same grace instead of hooking each one. :hover too: a rail under a
    // still pointer may not have had its pointerenter yet, and gets none if the pointer leaves right after a menu closed.
    if (
      rail.matches(':hover') ||
      railMenuOpen(rail) ||
      isHeld(keyboardFocusIn(slidingPart(rail)))
    ) {
      scheduleHide(hideTimerRef, pointerInsideRef, railRef, setPeeking, isHeld)
      return
    }
    hideRail(rail, setPeeking)
  }, PEEK_HIDE_DELAY_MS)
}

/**
 * Dock-style auto-hide for the rail: the left-edge lip opens it after a short hover intent, keyboard focus opens it
 * at once, and it hides once the pointer has left, no menu opened from the rail is still open, and keyboard focus has
 * moved elsewhere. Off, it reports never peeking and does nothing.
 * The workspace list shares it and passes a stable `isHeld`: more reasons to stay out, and turning auto-hide on (the
 * user collapsed the list) then hides at once unless one of them holds.
 */
export function useAppRailAutoHide(
  autoHide: boolean,
  railRef: React.RefObject<HTMLElement | null>,
  isHeld?: IsHeld
): AppRailAutoHide {
  const [peeking, setPeeking] = useState(false)
  const pointerInsideRef = useRef(false)
  const openTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)

  // Turning auto-hide on from the rail itself keeps the rail out under the pointer; it then hides like a peek once
  // its menu closes and the pointer leaves. Turning it off docks the rail, so there is nothing to peek.
  const [prevAutoHide, setPrevAutoHide] = useState(autoHide)
  if (prevAutoHide !== autoHide) {
    setPrevAutoHide(autoHide)
    setPeeking(autoHide)
  }

  const pointerLeft = useCallback((): void => {
    pointerInsideRef.current = false
    if (peeking) {
      scheduleHide(hideTimerRef, pointerInsideRef, railRef, setPeeking, isHeld)
    }
  }, [isHeld, peeking, railRef])

  useEffect(() => {
    if (!autoHide) {
      pointerInsideRef.current = false
    }
    return () => {
      clearTimer(openTimerRef)
      clearTimer(hideTimerRef)
    }
  }, [autoHide])

  useEffect(() => {
    if (autoHide && isHeld && !isHeld() && railRef.current) {
      hideRail(railRef.current, setPeeking)
    }
  }, [autoHide, isHeld, railRef])

  // A peek that opened with the pointer elsewhere (keyboard focus, or turning auto-hide on) still needs a hide check.
  useEffect(() => {
    if (autoHide && peeking && !pointerInsideRef.current) {
      scheduleHide(hideTimerRef, pointerInsideRef, railRef, setPeeking, isHeld)
    }
  }, [autoHide, isHeld, peeking, railRef])

  // Native, not React: React's enter/leave follow the fiber tree, so a portaled menu still counts as inside the rail.
  useEffect(() => {
    const rail = railRef.current
    if (!autoHide || !rail) {
      return
    }
    const enter = (): void => {
      pointerInsideRef.current = true
      clearTimer(hideTimerRef)
      // A rail out only because the list peeks must not leave from under the pointer once the list docks.
      if (rail.closest('[data-workspace-list-auto-hide="peeking"]')) {
        setPeeking(true)
      }
    }
    rail.addEventListener('pointerenter', enter)
    rail.addEventListener('pointerleave', pointerLeft)
    return () => {
      rail.removeEventListener('pointerenter', enter)
      rail.removeEventListener('pointerleave', pointerLeft)
    }
  }, [autoHide, pointerLeft, railRef])

  if (!autoHide) {
    return { peeking: false, lipHandlers: {}, navHandlers: {} }
  }

  return {
    peeking,
    lipHandlers: {
      onPointerEnter: (event) => {
        // A drag (text selection, pane or list resize) that crosses the edge is not a request for the rail.
        if (event.buttons !== 0) {
          return
        }
        // The edge counts as the rail: the rail slides in under a resting pointer, and hover on a moving element only
        // updates on the next pointer move, so until then the lip is where the pointer is known to be.
        pointerInsideRef.current = true
        clearTimer(hideTimerRef)
        clearTimer(openTimerRef)
        openTimerRef.current = window.setTimeout(() => {
          openTimerRef.current = null
          setPeeking(true)
        }, PEEK_OPEN_DELAY_MS)
      },
      // Fires on the first move after the peek makes the lip inert: onto the rail (whose enter follows and cancels
      // the hide) or away from it.
      onPointerLeave: () => {
        clearTimer(openTimerRef)
        pointerLeft()
      }
    },
    navHandlers: {
      onFocusCapture: (event) => {
        // Only keyboard focus (Tab, F6, roving) pulls the rail out; programmatic focus recovery after a click does not.
        // React also bubbles focus from portaled menus and dialogs opened from the rail; those must not pull it out.
        const target = event.target
        if (
          target instanceof HTMLElement &&
          railRef.current?.contains(target) &&
          target.matches(':focus-visible')
        ) {
          clearTimer(hideTimerRef)
          setPeeking(true)
          // A focused list control that removes itself fires no blur, so the list keeps checking instead of waiting.
          if (isHeld && !pointerInsideRef.current) {
            scheduleHide(hideTimerRef, pointerInsideRef, railRef, setPeeking, isHeld)
          }
        }
      },
      onBlurCapture: () => {
        if (peeking && !pointerInsideRef.current) {
          scheduleHide(hideTimerRef, pointerInsideRef, railRef, setPeeking, isHeld)
        }
      }
    }
  }
}
