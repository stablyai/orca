import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import { runPageMotion } from '../../components/motion/page-motion.web'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import {
  cubicBezierCss,
  EASE_OUT_CSS,
  SHEET_CURVE
} from '../../components/motion/sheet-motion-values'
import { noteRowsMoving } from '../../platform/repeat-tap.web'

// As the rows in the section above it, so nothing opens between them.
export const SECTION_MOVE_MS = MOTION_ROLES.listChange.ms
export const SECTION_FADE_MS = 180
// Further than this a slide would run over the rows between, so the section fades in where it now is.
const SECTION_GLIDE_MAX = 120

const MOVE = { duration: SECTION_MOVE_MS, easing: cubicBezierCss(SHEET_CURVE) }
const FADE = { duration: SECTION_FADE_MS, easing: EASE_OUT_CSS }

/**
 * As the app's own: a section fades in when it arrives and glides when the ones above it change height.
 * Reanimated's web layout animation scales the section to its old size, which squashes its text; this only
 * slides it.
 */
export function GlidingSection(props: {
  fades: boolean
  glides: boolean
  style: StyleProp<ViewStyle>
  onLayout: (event: LayoutChangeEvent) => void
  children: ReactNode
}) {
  const nodeRef = useRef<HTMLElement | null>(null)
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })

  useLayoutEffect(() => {
    const node = nodeRef.current
    const list = node?.parentElement
    if (!node || !list) {
      return
    }
    const fadeIn = () => {
      const fade = runPageMotion(node, {
        from: { opacity: 0 },
        to: { opacity: 1 },
        timing: FADE,
        onSettled: () => fade.stop()
      })
    }
    if (latest.current.fades) {
      fadeIn()
    }
    let top = node.offsetTop
    // A list that keeps someone's place scrolls by as much as the sections moved, so they don't.
    const scroller = list.parentElement
    let scrolled = scroller?.scrollTop ?? 0
    const noteScroll = () => {
      scrolled = scroller?.scrollTop ?? 0
    }
    scroller?.addEventListener('scroll', noteScroll, { passive: true })
    // Runs between layout and paint, for a change in this section or any above it, so none is seen to jump.
    const observer = new ResizeObserver(() => {
      if (list.offsetHeight === 0) {
        return
      }
      const next = node.offsetTop
      const moved = top - next + (scroller?.scrollTop ?? 0) - scrolled
      top = next
      noteScroll()
      if (moved === 0 || !latest.current.glides) {
        return
      }
      if (Math.abs(moved) > SECTION_GLIDE_MAX) {
        gliding?.cancel()
        fadeIn()
        return
      }
      const { m42 } = new DOMMatrixReadOnly(getComputedStyle(node).transform)
      const glide = node.animate(
        [{ transform: `translateY(${String(moved + m42)}px)` }, { transform: 'translateY(0)' }],
        MOVE
      )
      noteRowsMoving(MOVE.duration)
      gliding?.cancel()
      gliding = glide
    })
    let gliding: Animation | null = null
    observer.observe(list)
    for (const section of list.children) {
      observer.observe(section)
    }
    return () => {
      observer.disconnect()
      scroller?.removeEventListener('scroll', noteScroll)
      gliding?.cancel()
    }
  }, [])

  return (
    <View
      ref={(view: unknown) => {
        nodeRef.current = view instanceof HTMLElement ? view : null
      }}
      style={props.style}
      onLayout={props.onLayout}
    >
      {props.children}
    </View>
  )
}
