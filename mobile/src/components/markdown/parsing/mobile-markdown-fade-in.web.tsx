import type { ReactNode } from 'react'
import { cubicBezierCss } from '../../motion/sheet-motion-values'
import { ease } from '../../../ui/motion/motion-tokens'

export const WORD_FADE_MS = 180

const FADE_IN: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }]
const FADE_TIMING: KeyframeAnimationOptions = {
  duration: WORD_FADE_MS,
  easing: cubicBezierCss(ease.out)
}

// A Web Animation started as the span mounts, so words already drawn never fade again, and,
// unlike a CSS animation, it fires no DOM events for React's root listeners. A plain span, not a
// Text: spans are drawn every step, and a Text's hooks cost more than its words.
function fadeIn(node: HTMLElement | null): void {
  if (node !== null && typeof node.animate === 'function') {
    node.animate(FADE_IN, FADE_TIMING)
  }
}

export const fadeInSpan: ((children: ReactNode, key: string) => ReactNode) | null = (
  children,
  key
) => (
  <span key={key} ref={fadeIn}>
    {children}
  </span>
)
