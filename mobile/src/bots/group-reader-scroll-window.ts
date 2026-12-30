/** How long a touch still explains a scroll on a page that reports no drags. */
export const GROUP_READER_SCROLL_MS = 300

/** A scroll the page started must not keep the touch, or it is read as the reader leaving the end. */
export function retainGroupReaderWindow(readerAt: number, ownScroll: boolean): number {
  return ownScroll ? 0 : readerAt
}

/** True when this scroll is still inside the reader's touch window. */
export function groupScrollIsByReader(readerAt: number, now: number): boolean {
  return now - readerAt < GROUP_READER_SCROLL_MS
}
