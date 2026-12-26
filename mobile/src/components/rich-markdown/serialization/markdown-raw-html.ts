// CommonMark raw HTML: an open tag with its attributes, or a comment. Each whitespace run has one way to match,
// so a tag that never closes fails in one pass instead of backtracking through every split.
const LINE_SPACE = String.raw`[ \t]*(?:\n[ \t]*)?`
const SPACE_BEFORE_ATTRIBUTE = String.raw`(?:[ \t]+(?:\n[ \t]*)?|\n[ \t]*)`
const VALUE = String.raw`(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*")`
const ATTRIBUTE = String.raw`${SPACE_BEFORE_ATTRIBUTE}[A-Za-z_:][\w.:-]*(?:${LINE_SPACE}=${LINE_SPACE}${VALUE})?`
const OPEN_TAG = new RegExp(
  String.raw`<[A-Za-z][A-Za-z\d-]*(?:${ATTRIBUTE})*${LINE_SPACE}\/?>`,
  'y'
)

/** Where the last `-->` search landed: -2 before the first one, -1 once none is left. Keeps unclosed `<!--` runs O(n). */
export type CommentCloseCursor = [number]

/** Where the raw HTML tag or comment starting at `start` ends, or -1; the reader shows it as written. */
export function rawHtmlEnd(text: string, start: number, cursor: CommentCloseCursor): number {
  if (text.startsWith('<!--', start)) {
    if (text.startsWith('>', start + 4)) {
      return start + 5
    }
    if (text.startsWith('->', start + 4)) {
      return start + 6
    }
    if (cursor[0] !== -1 && cursor[0] < start + 4) {
      cursor[0] = text.indexOf('-->', start + 4)
    }
    return cursor[0] === -1 ? -1 : cursor[0] + 3
  }
  OPEN_TAG.lastIndex = start
  return OPEN_TAG.test(text) ? OPEN_TAG.lastIndex : -1
}
