/** The element a reader's selection starts in, and where it was within the column. */
export type NativeChatHeldLine = { element: Element; top: number }

const topWithin = (element: Element, column: HTMLElement): number =>
  element.getBoundingClientRect().top - column.getBoundingClientRect().top

export function nativeChatSelectedLine(column: HTMLElement | null): NativeChatHeldLine | null {
  const node = column?.ownerDocument.getSelection()?.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  return column && element && element !== column && column.contains(element)
    ? { element, top: topWithin(element, column) }
    : null
}

/** A short page's free space above it takes up growth while the reader follows the end. For a reader who
 *  holds the page it is fixed at its size, so rows landing below don't move the line being read, and rows
 *  landing above the held line still take it up. */
export function holdNativeChatFreeSpace(
  scroller: HTMLElement | null,
  column: HTMLElement | null,
  following: boolean,
  scrollTo: (top: number) => void,
  line: NativeChatHeldLine | null = null
): void {
  if (!scroller || !column) {
    return
  }
  const space = Number.parseFloat(column.style.marginTop)
  if (following) {
    column.style.marginTop = ''
  } else if (Number.isNaN(space)) {
    column.style.marginTop = getComputedStyle(column).marginTop
  } else if (space > 0 && scroller.scrollTop >= space) {
    // Older rows filled in above it: the same view without the gap over them.
    // Read first: near the end, losing the gap already pulls the scroller back.
    const top = scroller.scrollTop - space
    column.style.marginTop = '0px'
    scroller.scrollTop = top
  } else if (space > 0 && line?.element.isConnected) {
    const top = topWithin(line.element, column)
    const grown = top - line.top
    line.top = top
    if (grown !== 0) {
      const scrolled = scroller.scrollTop + Math.max(0, grown - space)
      column.style.marginTop = `${Math.max(0, space - grown)}px`
      if (scrolled !== scroller.scrollTop) {
        scrollTo(scrolled)
      }
    }
  }
}
