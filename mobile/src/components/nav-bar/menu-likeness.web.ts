import { MOTION_ROLES } from '../motion/motion-roles'
import { EASE_OUT_CSS } from '../motion/sheet-motion-values'

/**
 * Fades a copy of a window-high menu out in its place, so the menu itself can go at once. Its layer
 * takes the taps meanwhile, as a closing menu does: a double tap must not reach the row under it.
 */
export function fadeOutLikeness(node: unknown): boolean {
  if (!(node instanceof HTMLElement)) {
    return false
  }
  const likeness = document.importNode(node, true)
  likeness.inert = true
  const layer = document.createElement('div')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:fixed;inset:0;z-index:9999'
  layer.append(likeness)
  document.body.append(layer)
  // A copied list starts back at its top.
  const originals = node.querySelectorAll('*')
  likeness.querySelectorAll('*').forEach((copy, index) => {
    const { scrollTop } = originals[index]
    if (scrollTop > 0) {
      copy.scrollTop = scrollTop
    }
  })
  const fade = likeness.animate([{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }], {
    duration: MOTION_ROLES.menuClose.opacityMs,
    easing: EASE_OUT_CSS,
    fill: 'forwards'
  })
  fade.onfinish = () => layer.remove()
  fade.oncancel = () => layer.remove()
  return true
}
