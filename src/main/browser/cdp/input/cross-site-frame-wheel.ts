import { BrowserError } from '../../browser-error'
import type { Point } from './cross-site-frame-geometry'
import { isRecord } from './cross-site-frame-hit-test'

// Page-level wheel events do not scroll an out-of-process frame on an offscreen page, so the frame
// scrolls itself: per axis, the deepest scrollable under the point, else the frame's viewport.
// Same-origin frames inside it share its process and get no frame target of their own, so the
// expression descends into them and chains outward like a native wheel.

/** A Runtime.evaluate expression that scrolls the frame at a frame-local point by the wheel delta. */
export function frameWheelScrollExpression(at: Point, deltaX: number, deltaY: number): string {
  const args = JSON.stringify({ x: at.x, y: at.y, dx: deltaX, dy: deltaY })
  return `((a) => {
  const edge = (pos, max, rtl, d) => {
    // RTL horizontal offsets run from -max up to 0.
    const [lo, hi] = rtl ? [1 - max, 0] : [0, max]
    return d > 0 ? pos < hi - 1 : pos > lo
  }
  const room = (el, vertical, d) => {
    const s = getComputedStyle(el)
    if (!/auto|scroll|overlay/.test(vertical ? s.overflowY : s.overflowX)) return false
    return vertical
      ? edge(el.scrollTop, el.scrollHeight - el.clientHeight, false, d)
      : edge(el.scrollLeft, el.scrollWidth - el.clientWidth, s.direction === 'rtl', d)
  }
  const hit = (doc, x, y) => {
    let el = doc.elementFromPoint(x, y)
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === el) break
      el = inner
    }
    return el
  }
  // Flat-tree parent: a slotted node's slot, else its parent, else a shadow root's host.
  const up = (el) => el.assignedSlot || el.parentElement || el.getRootNode().host || null
  const levels = []
  let doc = document
  let x = a.x
  let y = a.y
  for (;;) {
    const start = hit(doc, x, y)
    levels.unshift({ doc, start })
    let inner = null
    try {
      inner = start && /^I?FRAME$/.test(start.tagName) ? start.contentDocument : null
    } catch {}
    if (!inner) break
    const r = start.getBoundingClientRect()
    const s = getComputedStyle(start)
    x -= r.left + start.clientLeft + (parseFloat(s.paddingLeft) || 0)
    y -= r.top + start.clientTop + (parseFloat(s.paddingTop) || 0)
    doc = inner
  }
  for (const vertical of [true, false]) {
    const d = vertical ? a.dy : a.dx
    if (d === 0) continue
    let target = null
    for (const level of levels) {
      const root = level.doc.documentElement
      const rootStyle = getComputedStyle(root)
      // The body is its own scroll container once the root's overflow is not visible.
      const bodyOwn = rootStyle.overflowX !== 'visible' || rootStyle.overflowY !== 'visible'
      for (let el = level.start; el && el !== root; el = up(el)) {
        if (el === level.doc.body && !bodyOwn) break
        if (room(el, vertical, d)) {
          target = el
          break
        }
      }
      if (target) break
      const view = level.doc.scrollingElement
      const viewRoom =
        view &&
        (vertical
          ? edge(view.scrollTop, view.scrollHeight - view.clientHeight, false, d)
          : edge(view.scrollLeft, view.scrollWidth - view.clientWidth, rootStyle.direction === 'rtl', d))
      if (viewRoom) {
        target = level.doc.defaultView
        break
      }
    }
    ;(target || window).scrollBy(
      vertical ? { top: d, behavior: 'instant' } : { left: d, behavior: 'instant' }
    )
  }
})(${args})`
}

/** Scrolls the frame behind `send`, rejecting when the expression throws in the page. */
export async function scrollFrameAt(
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  at: Point,
  deltaX: number,
  deltaY: number
): Promise<void> {
  const response = await send('Runtime.evaluate', {
    expression: frameWheelScrollExpression(at, deltaX, deltaY),
    returnByValue: true
  })
  // Why: Runtime.evaluate resolves with exceptionDetails instead of rejecting when the page throws.
  const details = isRecord(response) ? response.exceptionDetails : undefined
  if (isRecord(details)) {
    const exception = isRecord(details.exception) ? details.exception : {}
    const message = [exception.description, details.text].find(
      (m): m is string => typeof m === 'string'
    )
    throw new BrowserError('browser_eval_error', message ?? 'Frame wheel scroll failed')
  }
}
