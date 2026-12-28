import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'

// Measured in Chromium: 10k items draw in about 0.5 s, 87k in 18 s; past here cost grows faster than size.
const MAX_LIST_ITEMS = 10_000
const LIST_ITEM_LINE = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])(?=\s|$)/
const LIST_ITEM_LINES = new RegExp(LIST_ITEM_LINE, 'gm')

// Reading a match's position in one text node of 87k lines takes 1 ms, so find would freeze.
const PLAIN_TEXT_LINES = /(?:[^\n]*\n){1,200}|[^\n]+$/g

/** The source in pieces to draw as plain text, when it has more list items than Markdown can draw
 *  without freezing the window. */
export function runawayMarkdownListText(
  markdown: string
): readonly { start: number; text: string }[] | null {
  return hasRunawayMarkdownList(markdown)
    ? Array.from(markdown.matchAll(PLAIN_TEXT_LINES), (lines) => ({
        start: lines.index,
        text: lines[0]
      }))
    : null
}

function hasRunawayMarkdownList(markdown: string): boolean {
  // An item's line takes at least two characters.
  if (markdown.length < MAX_LIST_ITEMS * 2) {
    return false
  }
  LIST_ITEM_LINES.lastIndex = 0
  let items = 0
  while (items <= MAX_LIST_ITEMS && LIST_ITEM_LINES.test(markdown)) {
    items += 1
  }
  if (items <= MAX_LIST_ITEMS) {
    return false
  }
  // A long diff or YAML file in a code fence has lines like these and draws fast.
  const fences = createMarkdownFenceTracker()
  items = 0
  return markdown
    .split(/\r\n?|\n/)
    .some(
      (line) =>
        !fences.consume(line) &&
        !fences.insideFence &&
        LIST_ITEM_LINE.test(line) &&
        ++items > MAX_LIST_ITEMS
    )
}
