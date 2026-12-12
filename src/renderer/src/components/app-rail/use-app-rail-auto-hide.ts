import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Hover intent before the edge opens the rail, so sweeping the pointer past the window edge does nothing. */
export const PEEK_OPEN_DELAY_MS = 90
/** Grace after the pointer leaves, so overshooting the rail by a few pixels does not slam it shut. */
export const PEEK_HIDE_DELAY_MS = 320
/**
 * Compact mode's passive trigger zone: how far from the left edge a pointermove counts as reaching for the rail.
 * Passive (a window listener, never an overlay), so it blocks no clicks; wide enough to clear Windows' ~6 px DWM
 * resize border with a generous net catch zone.
 */
export const EDGE_PROXIMITY_PX = 20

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

// Module-level (refs and a state setter in, nothing captured from a render) so the effect that schedules it needs no
// lint suppression, which would make the React Compiler skip the hook.
function scheduleHide(
  hideTimerRef: React.RefObject<number | null>,
  pointerInsideRef: React.RefObject<boolean>,
  inEdgeZoneRef: React.RefObject<boolean>,
  railRef: React.RefObject<HTMLElement | null>,
  setPeeking: (peeking: boolean) => void
): void {
  clearTimer(hideTimerRef)
  hideTimerRef.current = window.setTimeout(() => {
    hideTimerRef.current = null
    const rail = railRef.current
    // :hover too, because a rail that slid in under a still pointer may not have had its pointerenter yet; the edge
    // zone too, because a cursor resting inside the passive zone is still reaching for the rail.
    if (!rail || pointerInsideRef.current || inEdgeZoneRef.current || rail.matches(':hover')) {
      return
    }
    // Menus close by many paths, so re-check on the same grace instead of hooking each one.
    if (railMenuOpen(rail) || keyboardFocusIn(rail)) {
      scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
      return
    }
    // A control the pointer clicked keeps focus after the rail slides away; drop it so nothing focused sits off-screen.
    const active = document.activeElement
    if (active instanceof HTMLElement && rail.contains(active)) {
      active.blur()
    }
    setPeeking(false)
  }, PEEK_HIDE_DELAY_MS)
}

/**
 * Dock-style auto-hide for the rail: the left-edge lip opens it after a short hover intent, keyboard focus opens it
 * at once, and it hides once the pointer has left, no menu opened from the rail is still open, and keyboard focus has
 * moved elsewhere. Off, it reports never peeking and does nothing. With `compactAutoHide`, a passive window
 * pointermove detector widens the trigger zone to `EDGE_PROXIMITY_PX` without any click-eating overlay, and while
 * peeking, staying inside that zone anywhere along the full-height edge runway holds the rail open.
 */
export function useAppRailAutoHide(
  autoHide: boolean,
  railRef: React.RefObject<HTMLElement | null>,
  compactAutoHide = false
): AppRailAutoHide {
  const [peeking, setPeeking] = useState(false)
  const pointerInsideRef = useRef(false)
  // The pointer's last move put it inside the compact mode's passive edge zone; a cursor resting there still counts
  // as reaching for the rail, so a scheduled hide must not fire until it leaves.
  const inEdgeZoneRef = useRef(false)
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
      scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
    }
  }, [peeking, railRef])

  useEffect(() => {
    if (!autoHide) {
      pointerInsideRef.current = false
    }
    return () => {
      clearTimer(openTimerRef)
      clearTimer(hideTimerRef)
    }
  }, [autoHide])

  // A peek that opened with the pointer elsewhere (keyboard focus, or turning auto-hide on) still needs a hide check.
  useEffect(() => {
    if (autoHide && peeking && !pointerInsideRef.current && !inEdgeZoneRef.current) {
      scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
    }
  }, [autoHide, peeking, railRef])

  // Native, not React: React's enter/leave follow the fiber tree, so a portaled menu still counts as inside the rail.
  useEffect(() => {
    const rail = railRef.current
    if (!autoHide || !rail) {
      return
    }
    const enter = (): void => {
      pointerInsideRef.current = true
      clearTimer(hideTimerRef)
    }
    rail.addEventListener('pointerenter', enter)
    rail.addEventListener('pointerleave', pointerLeft)
    return () => {
      rail.removeEventListener('pointerenter', enter)
      rail.removeEventListener('pointerleave', pointerLeft)
    }
  }, [autoHide, pointerLeft, railRef])

  // Compact mode's passive edge trigger: a window pointermove listener, so no overlay ever eats a sidebar click.
  // Inside the zone it arms the same hover-intent open timer the lip uses and holds off any scheduled hide, so a
  // cursor resting there keeps the pill open; leaving the zone before the open fires cancels it, so brushing past
  // never pops the rail. Leaving the zone while peeking starts the hide, and so does leaving the window across the
  // edge. Drags never trigger it.
  useEffect(() => {
    if (!autoHide || !compactAutoHide) {
      // Turning compact off while the pointer rests in the passive zone drops the zone hold; schedule the hide on
      // the normal grace instead of leaving the pill stuck open until the next rail event.
      const wasInEdgeZone = inEdgeZoneRef.current
      inEdgeZoneRef.current = false
      if (autoHide && peeking && wasInEdgeZone && !pointerInsideRef.current) {
        scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
      }
      return
    }
    const onPointerMove = (event: PointerEvent): void => {
      if (event.buttons === 0 && event.clientX <= EDGE_PROXIMITY_PX) {
        inEdgeZoneRef.current = true
        clearTimer(hideTimerRef)
        if (!peeking && openTimerRef.current === null) {
          openTimerRef.current = window.setTimeout(() => {
            openTimerRef.current = null
            setPeeking(true)
          }, PEEK_OPEN_DELAY_MS)
        }
        return
      }
      const wasInEdgeZone = inEdgeZoneRef.current
      inEdgeZoneRef.current = false
      clearTimer(openTimerRef)
      if (wasInEdgeZone && peeking && !pointerInsideRef.current) {
        scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
      }
    }
    // Leaving the window (across the left edge, or any other edge while the pointer was in the zone) must hide the
    // pill on the same grace instead of leaving it stuck open with no pointer left to report its departure.
    const onLeaveWindow = (): void => {
      const wasInEdgeZone = inEdgeZoneRef.current
      inEdgeZoneRef.current = false
      clearTimer(openTimerRef)
      if (wasInEdgeZone && peeking && !pointerInsideRef.current) {
        scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
      }
    }
    window.addEventListener('pointermove', onPointerMove)
    document.addEventListener('mouseleave', onLeaveWindow)
    window.addEventListener('blur', onLeaveWindow)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('mouseleave', onLeaveWindow)
      window.removeEventListener('blur', onLeaveWindow)
      clearTimer(openTimerRef)
    }
  }, [autoHide, compactAutoHide, peeking, railRef])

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
        }
      },
      onBlurCapture: () => {
        if (peeking && !pointerInsideRef.current) {
          scheduleHide(hideTimerRef, pointerInsideRef, inEdgeZoneRef, railRef, setPeeking)
        }
      }
    }
  }
}
