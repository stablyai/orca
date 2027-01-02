import { useLayoutEffect, useState } from 'react'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { endSpinnerWait, startSpinnerWait } from './spinner-wait'

/** Keeps a wait clear until it has outlasted the spinner's delay, then fades it in: a quick answer never flashes a spinner. */
export function useSpinnerWait(waiting: boolean): ReturnType<typeof useMotionState> {
  const [spinner, setSpinner] = useState<{ fadeMs: number } | null>(null)
  useLayoutEffect(() => {
    if (!waiting) {
      setSpinner(null)
      return undefined
    }
    const { delayMs, ...wait } = startSpinnerWait()
    if (wait.spinning) {
      setSpinner({ fadeMs: 0 })
      return () => endSpinnerWait(wait)
    }
    const timer = setTimeout(() => {
      wait.spinning = true
      setSpinner({ fadeMs: MOTION_ROLES.contentSwap.spinnerFadeMs })
    }, delayMs)
    return () => {
      clearTimeout(timer)
      endSpinnerWait(wait)
    }
  }, [waiting])
  return useMotionState(
    { opacity: waiting && spinner === null ? 0 : 1 },
    // Only the delayed entrance fades; a view that turns into a wait hides at once.
    { duration: waiting && spinner !== null ? spinner.fadeMs : 0, curve: EASE_OUT }
  )
}
