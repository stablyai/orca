import { useContext, useEffect, useState } from 'react'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { cssTransition, type TransitionedProperty } from '../../../components/motion/css-transition'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { MobileSessionDockOverlapContext } from '../../../session/mobile-session-dock-overlap'

export const DOCK_KEYS_CLOSE_MS = 200

function useDockKeysMs(open: boolean): number {
  const reduceMotion = useReduceMotion()
  return reduceMotion ? 0 : open ? CONTENT_RESIZE_MS : DOCK_KEYS_CLOSE_MS
}

/** The open keys and the terminal they push up share this, so a tap turns both round together. */
export function useDockKeysTransition(open: boolean) {
  return cssTransition(['transform'], useDockKeysMs(open), SHEET_CURVE)
}

/** For what rests above the dock: its keys' own transition while they slide, and nothing after. */
export function useDockKeysRide() {
  const overlap = useContext(MobileSessionDockOverlapContext)
  const ms = useDockKeysMs(overlap > 0)
  const [drawn, setDrawn] = useState({ overlap, rides: false })
  if (drawn.overlap !== overlap) {
    setDrawn({ overlap, rides: true })
  }
  useEffect(() => {
    if (!drawn.rides) {
      return undefined
    }
    const landed = setTimeout(() => setDrawn((now) => ({ ...now, rides: false })), ms)
    return () => clearTimeout(landed)
  }, [drawn, ms])
  return (...properties: TransitionedProperty[]) =>
    drawn.rides && cssTransition(properties, ms, SHEET_CURVE)
}
