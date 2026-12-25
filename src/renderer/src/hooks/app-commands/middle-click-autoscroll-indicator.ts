export function createMiddleClickAutoscrollIndicator(
  ownerDocument: Document,
  anchorX: number,
  anchorY: number
) {
  const indicator = ownerDocument.createElement('div')
  indicator.dataset.middleClickAutoscrollIndicator = ''
  indicator.setAttribute('aria-hidden', 'true')
  indicator.style.cssText = `position:fixed;left:${anchorX}px;top:${anchorY}px;width:40px;height:40px;transform:translate(-50%,-50%);border-radius:9999px;border:1px solid var(--border);background:var(--popover);color:var(--popover-foreground);box-shadow:var(--shadow-floating);pointer-events:none;z-index:9999`
  const makeArrow = (label: string, css: string): HTMLElement => {
    const arrow = ownerDocument.createElement('span')
    arrow.textContent = label
    arrow.style.cssText = `position:absolute;font-size:9px;line-height:1;opacity:.25;${css}`
    indicator.appendChild(arrow)
    return arrow
  }
  const arrows = {
    up: makeArrow('▲', 'top:3px;left:50%;transform:translateX(-50%)'),
    down: makeArrow('▼', 'bottom:3px;left:50%;transform:translateX(-50%)'),
    left: makeArrow('◀', 'left:4px;top:50%;transform:translateY(-50%)'),
    right: makeArrow('▶', 'right:4px;top:50%;transform:translateY(-50%)')
  }
  const dot = ownerDocument.createElement('span')
  dot.style.cssText =
    'position:absolute;left:50%;top:50%;width:4px;height:4px;border-radius:9999px;background:currentColor;transform:translate(-50%,-50%)'
  indicator.appendChild(dot)
  ownerDocument.body.appendChild(indicator)
  return { indicator, arrows }
}
