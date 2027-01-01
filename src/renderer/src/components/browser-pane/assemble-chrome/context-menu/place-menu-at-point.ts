/** Puts a fixed-position menu's corner at a point, flipped where it would leave the window. */
export function placeMenuAtPoint(menu: HTMLElement, point: { x: number; y: number }): void {
  menu.style.left = `${point.x}px`
  menu.style.top = `${point.y}px`
  const rect = menu.getBoundingClientRect()
  // A transform or backdrop-filter on an ancestor shifts "fixed" elements, even through a portal.
  const shiftX = point.x - rect.left
  const shiftY = point.y - rect.top
  const left = rect.right > window.innerWidth ? point.x - rect.width : point.x
  const top = rect.bottom > window.innerHeight ? point.y - rect.height : point.y
  menu.style.left = `${Math.max(0, left) + shiftX}px`
  menu.style.top = `${Math.max(0, top) + shiftY}px`
}
