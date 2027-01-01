import { hostOs } from '../../../platform/host-os'

// A scroller that moved this recently may still be flinging.
const MOVING_MS = 100
// Long enough for the fling to find that nothing scrolls.
const HELD_MS = 200

/** Android keeps a fling going after Back takes its scroller away, and spends the next tap on stopping it. */
export function createFlingStop(): () => void {
  if (hostOs() !== 'android') {
    return () => {}
  }
  let last: { node: HTMLElement; at: number } | null = null
  document.addEventListener(
    'scroll',
    ({ target }) => {
      if (target instanceof HTMLElement) {
        last = { node: target, at: performance.now() }
      }
    },
    { capture: true, passive: true }
  )
  return () => {
    if (last === null || performance.now() - last.at > MOVING_MS) {
      return
    }
    const { node } = last
    node.style.overflow = 'hidden'
    setTimeout(() => node.style.removeProperty('overflow'), HELD_MS)
  }
}
