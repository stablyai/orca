export type ReadingLine = {
  key: string
  path: number[]
  text: string
  start: number
  top: number
  offset: number
}

const lines = new WeakMap<HTMLElement, ReadingLine>()

export function captureReadingLine(scroll: Element): ReadingLine | undefined {
  const bounds = scroll.getBoundingClientRect()
  const doc = scroll.ownerDocument
  const y = bounds.top + 1
  const markdown = doc
    .elementFromPoint?.(bounds.left + bounds.width / 2, y)
    ?.closest('.native-chat-markdown')
  const row = markdown?.closest<HTMLElement>('[data-native-chat-row-key]')
  const key = row?.dataset.nativeChatRowKey
  if (!markdown || !row || !key || !scroll.contains(row) || row.offsetHeight <= bounds.height) {
    return
  }
  const caret = doc.caretPositionFromPoint?.(markdown.getBoundingClientRect().left + 1, y)
  if (!caret || !(caret.offsetNode instanceof Text) || !markdown.contains(caret.offsetNode)) {
    return
  }
  const box = caret.getClientRect()
  if (!box?.height || box.bottom <= bounds.top || box.top > bounds.top + box.height) {
    return
  }

  // Hidden tabs can unmount the whole row. Keep the path to the text without retaining its DOM.
  const path: number[] = []
  for (let node: Node = caret.offsetNode; node !== row;) {
    const parent = node.parentNode
    if (!parent) {
      return
    }
    path.push(Array.prototype.indexOf.call(parent.childNodes, node))
    node = parent
  }
  const line = {
    key,
    path: path.toReversed(),
    text: caret.offsetNode.data,
    start: caret.offset,
    top: Math.round(box.top - bounds.top),
    offset: bounds.top - row.getBoundingClientRect().top
  }
  lines.set(row, line)
  return line
}

// A pane drag can wrap the text before the virtualizer receives the new width.
export function observeReadingLine(
  transcript: HTMLElement | null,
  isFollowingEnd: () => boolean
): (() => void) | undefined {
  const scroll = transcript?.closest('[data-native-chat-scroll]')
  if (!scroll) {
    return
  }
  const remember = (): void => {
    if (!isFollowingEnd()) {
      captureReadingLine(scroll)
    }
  }
  scroll.addEventListener('scrollend', remember)
  return () => scroll.removeEventListener('scrollend', remember)
}

export function readingLineAt(
  scroll: Element,
  row: HTMLElement,
  offset: number,
  wrapped: boolean
): ReadingLine | undefined {
  const saved = lines.get(row)
  if (saved && Math.abs(saved.offset - offset) <= 1) {
    return saved
  }
  const current = wrapped ? undefined : captureReadingLine(scroll)
  return current?.key === row.dataset.nativeChatRowKey ? current : undefined
}

function rowOf(scroll: HTMLElement, line: ReadingLine): HTMLElement | null {
  return scroll.querySelector<HTMLElement>(`[data-native-chat-row-key="${CSS.escape(line.key)}"]`)
}

function offsetOf(row: HTMLElement, line: ReadingLine): number | undefined {
  let node: Node | undefined = row
  for (const index of line.path) {
    node = node?.childNodes[index]
  }
  if (!(node instanceof Text) || !node.data.startsWith(line.text)) {
    return
  }
  const range = row.ownerDocument.createRange()
  range.setStart(node, line.start)
  range.collapse(true)
  const rect = range.getBoundingClientRect()
  if (rect.height) {
    return rect.top - row.getBoundingClientRect().top - Math.max(line.top, 1 - rect.height)
  }
  return undefined
}

export function readingLineOffset(
  line: ReadingLine | undefined,
  scroll?: HTMLElement | null
): number | undefined {
  const row = line && scroll && rowOf(scroll, line)
  return line && row ? offsetOf(row, line) : undefined
}

export function readingLineScrollTop(
  line: ReadingLine,
  scroll: HTMLElement,
  post: HTMLElement
): number | undefined {
  const row = rowOf(post, line)
  if (!row) {
    return
  }
  const offset = offsetOf(row, line)
  if (offset !== undefined) {
    return (
      scroll.scrollTop +
      row.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top +
      offset
    )
  }
  return undefined
}

export function settleReadingLine(
  line: ReadingLine,
  scroll: HTMLElement,
  restore: (offset: number) => void
): 'stop' | 'stable' | 'moving' {
  const row = rowOf(scroll, line)
  if (!row) {
    restore(line.offset)
    return 'moving'
  }
  const offset = offsetOf(row, line)
  if (offset === undefined) {
    return 'stop'
  }
  const current = scroll.getBoundingClientRect().top - row.getBoundingClientRect().top
  if (Math.abs(current - offset) <= 0.5) {
    lines.set(row, { ...line, offset: current })
    return 'stable'
  }
  restore(offset)
  return 'moving'
}
