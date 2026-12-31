/** A short page's free space above it takes up growth while the reader follows the end. For a reader who
 *  holds the page it is fixed at its size, so rows landing below don't move the line being read. */
export function holdNativeChatFreeSpace(
  scroller: HTMLElement | null,
  column: HTMLElement | null,
  following: boolean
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
  }
}
