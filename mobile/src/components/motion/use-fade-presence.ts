import { useEffect, useState } from 'react'
import { useMotionState, type MotionSpec } from './page-motion'
import { MOTION_ROLES } from './motion-roles'
import { EASE_OUT } from './sheet-motion-values'

// A bar or pill arriving is content landing, so it takes the content swap's 150 ms fade.
const PRESENCE_FADE = {
  duration: MOTION_ROLES.contentSwap.crossfadeMs,
  curve: EASE_OUT
} satisfies MotionSpec

/**
 * A floating element that fades in when it comes and out when it goes, on the compositor on
 * pages, growing from `fromScale` as it does. Render while `mounted`; spread `motion.style` and pass `motion.ref` to its MotionView.
 * `visible` turns false as it leaves, so it stops taking touches before it has gone.
 */
export function useFadePresence(shown: boolean, fromScale = 1) {
  const [mounted, setMounted] = useState(shown)
  if (shown && !mounted) {
    setMounted(true)
  }
  // Mounts transparent, then turns visible a commit later so the fade has a start to run from.
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (shown) {
      setVisible(true)
      return undefined
    }
    setVisible(false)
    const leave = setTimeout(() => setMounted(false), PRESENCE_FADE.duration)
    return () => clearTimeout(leave)
  }, [shown])
  const motion = useMotionState(
    { opacity: visible ? 1 : 0, scale: visible ? 1 : fromScale },
    PRESENCE_FADE
  )
  return { mounted, visible, motion }
}
