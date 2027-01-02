// One thing changing into another in place: the box eases to its new height while the old words fade
// out and the new ones come in. A little blur joins the two, so they don't read as two things swapping.
import { useEffect, useState, type ReactNode } from 'react'
import type { ViewStyle } from 'react-native'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { cssTransition, MotionView } from '../../../../components/motion/css-transition'
import { EASE_OUT } from '../../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'

const OUT_MS = 110
const IN_MS = 220
const BLUR = 'blur(2px)'
/** A change this soon after drawing is the first read landing, not something happening. */
const READING_MS = 1000

type Phase = 'still' | 'out' | 'in'

export function MobileNativeChatMorph({
  face,
  cut = false,
  children
}: {
  /** Names what `children` is; a new name is what moves. */
  face: string
  /** Swaps at once: nothing changed, it was only just read. */
  cut?: boolean
  children: ReactNode
}): React.JSX.Element {
  const reduceMotion = useReduceMotion()
  const [held, setHeld] = useState<{ face: string; node: ReactNode; phase: Phase }>(() => ({
    face,
    node: children,
    phase: 'still'
  }))
  const { phase } = held
  const [reading, setReading] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setReading(false), READING_MS)
    return () => clearTimeout(timer)
  }, [])
  if (held.face !== face) {
    if (cut || reading) {
      setHeld({ face, node: children, phase: 'still' })
    } else if (phase !== 'out') {
      setHeld({ ...held, phase: 'out' })
    }
  } else if (phase === 'out') {
    setHeld({ face, node: children, phase: 'still' })
  } else if (held.node !== children) {
    // What shows now is what fades out later.
    setHeld({ ...held, node: children })
  }
  useEffect(() => {
    if (phase === 'out') {
      const timer = setTimeout(() => setHeld({ face, node: null, phase: 'in' }), OUT_MS)
      return () => clearTimeout(timer)
    }
    if (phase === 'in') {
      // The new words are laid out once unseen, so the fade has somewhere to start from.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setHeld((now) => ({ ...now, phase: 'still' })))
      })
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [phase, face])
  return (
    <AutoHeight>
      <MotionView
        pointerEvents={phase === 'still' ? 'auto' : 'none'}
        style={[
          LOOK[phase],
          reduceMotion && FLAT,
          cssTransition(
            ['opacity', 'filter', 'transform'],
            phase === 'out' ? OUT_MS : phase === 'in' ? 0 : IN_MS,
            EASE_OUT
          )
        ]}
      >
        {phase === 'out' ? held.node : children}
      </MotionView>
    </AutoHeight>
  )
}

const LOOK: Record<Phase, ViewStyle> = {
  still: { opacity: 1 },
  out: { opacity: 0, filter: BLUR },
  in: { opacity: 0, filter: BLUR, transform: [{ translateY: 4 }] }
}
const FLAT: ViewStyle = { transform: 'none', filter: 'none' }
