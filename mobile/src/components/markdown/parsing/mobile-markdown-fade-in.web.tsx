import type { ReactNode } from 'react'
import { EASE_OUT_CSS } from '../../motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'

export const WORD_FADE_MS = 180

const FADE_IN: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }]
const FADE_TIMING: KeyframeAnimationOptions = {
  duration: WORD_FADE_MS,
  easing: EASE_OUT_CSS
}

// A Web Animation started as the span mounts, so words already drawn never fade again, and,
// unlike a CSS animation, it fires no DOM events for React's root listeners. A plain span, not a
// Text: spans are drawn every step, and a Text's hooks cost more than its words.
function fadeIn(node: unknown): void {
  if (node instanceof HTMLElement) {
    node.animate(FADE_IN, FADE_TIMING)
  }
}

export function useWordFadeAllowed(): boolean {
  return !useReduceMotion()
}

export const fadeInRef: ((node: unknown) => void) | null = fadeIn

export const fadeInSpan: ((children: ReactNode, key: string) => ReactNode) | null = (
  children,
  key
) => (
  <span key={key} ref={fadeIn}>
    {children}
  </span>
)
