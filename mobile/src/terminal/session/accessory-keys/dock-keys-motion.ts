import { useContext, useState } from 'react'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { cssTransition } from '../../../components/motion/css-transition'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { MobileSessionDockOverlapContext } from '../../../session/mobile-session-dock-overlap'

export const DOCK_KEYS_CLOSE_MS = 200

/** The open keys and the terminal they push up share this, so a tap turns both round together. */
export function useDockKeysTransition(open: boolean) {
  const reduceMotion = useReduceMotion()
  const ms = open ? CONTENT_RESIZE_MS : DOCK_KEYS_CLOSE_MS
  return cssTransition(['transform'], reduceMotion ? 0 : ms, SHEET_CURVE)
}

/** What rests above the dock rides its keys up and down; a lift that comes from anything else lands at once. */
export function useLiftWithDockKeys(lift: number) {
  const overlap = useContext(MobileSessionDockOverlapContext)
  const [drawn, setDrawn] = useState({ overlap, lift, rides: false })
  if (drawn.overlap !== overlap || drawn.lift !== lift) {
    setDrawn({ overlap, lift, rides: drawn.overlap !== overlap })
  }
  const transition = useDockKeysTransition(overlap > 0)
  return [{ transform: [{ translateY: -lift }] }, drawn.rides && transition]
}
