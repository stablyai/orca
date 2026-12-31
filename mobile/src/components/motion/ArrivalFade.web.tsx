import { useLayoutEffect, useRef } from 'react'
import { View, type HostInstance } from 'react-native'
import { longWaitJustEnded } from '../feedback/spinner-wait'
import type { ArrivalFadeProps } from './ArrivalFade'
import { MOTION_ROLES } from './motion-roles'
import { pageMotionTiming, runPageMotion } from './page-motion.web'
import { EASE_OUT } from './sheet-motion-values'

export type { ArrivalFadeProps }

/** ArrivalFade.tsx on the compositor: what arrives is often a long list, whose own render would stall a fade drawn by script. */
export function ArrivalFade({ animate, children, ...view }: ArrivalFadeProps) {
  const root = useRef<HostInstance>(null)
  const arrived = useRef(false)
  // Before the first paint, which must already be clear.
  useLayoutEffect(() => {
    // Shown again from behind another tab or screen, this effect reruns over content that already arrived.
    const arrives = !arrived.current && (animate === 'after-wait' ? longWaitJustEnded() : animate)
    arrived.current = true
    const node: unknown = root.current
    if (!arrives || !(node instanceof HTMLElement)) {
      return undefined
    }
    const fade = runPageMotion(node, {
      from: { opacity: 0 },
      to: { opacity: 1 },
      timing: pageMotionTiming({
        duration: MOTION_ROLES.contentSwap.crossfadeMs,
        curve: EASE_OUT
      }),
      onSettled: () => fade.stop()
    })
    return fade.stop
    // Mount only: a later change of `animate` never replays the fade.
  }, [])
  return (
    <View {...view} ref={root}>
      {children}
    </View>
  )
}
