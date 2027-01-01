// A little apart, so a gap between two paragraphs at one height is text at another.
const HEIGHTS = [0.33, 0.36, 0.4, 0.45, 0.5, 0.6, 0.25]

type Line = { element: Element; top: number }

/** What starts nearest above or on the screen, so whatever resizes above it moves it too. */
export function lineOnScreen(scroller: HTMLElement): Line | null {
  const view = scroller.getBoundingClientRect()
  let nearest: Line | null = null
  for (const height of HEIGHTS) {
    const element = document.elementFromPoint(
      view.left + view.width / 2,
      view.top + view.height * height
    )
    if (!element || element === scroller || !scroller.contains(element)) {
      continue
    }
    const top = element.getBoundingClientRect().top - view.top
    if (top >= 0) {
      return { element, top }
    }
    if (!nearest || top > nearest.top) {
      nearest = { element, top }
    }
  }
  return nearest
}
