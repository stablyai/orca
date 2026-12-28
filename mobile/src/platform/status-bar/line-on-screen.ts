// A little apart, so a gap between two paragraphs at one height is text at another.
const HEIGHTS = [0.33, 0.36, 0.4, 0.45, 0.5, 0.6, 0.25]

/** Something in the scroller that starts on screen, so what resizes above it moves it; null when nothing does. */
export function lineOnScreen(scroller: HTMLElement): { element: Element; top: number } | null {
  const view = scroller.getBoundingClientRect()
  for (const height of HEIGHTS) {
    const element = document.elementFromPoint(
      view.left + view.width / 2,
      view.top + view.height * height
    )
    const top = element ? element.getBoundingClientRect().top - view.top : -1
    if (element && top >= 0 && element !== scroller && scroller.contains(element)) {
      return { element, top }
    }
  }
  return null
}
