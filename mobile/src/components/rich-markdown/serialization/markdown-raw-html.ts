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

const STAR_OR_BACKTICK = /[*`]/g

/** Where the last `-->` and star-or-backtick searches landed (`text.length` once none is left), so `<!--` runs stay O(n). */
export type RawHtmlCursor = [commentClose: number, starOrBacktick: number]

/**
 * Where the raw HTML tag or comment starting at `start` ends, or -1; the reader shows it as written.
 * One holding `*` or a backtick gives -1: the writer's star and code-span checks do not see raw HTML.
 */
export function rawHtmlEnd(text: string, start: number, cursor: RawHtmlCursor): number {
  const end = tagOrCommentEnd(text, start, cursor)
  if (end === -1) {
    return -1
  }
  if (cursor[1] < start) {
    STAR_OR_BACKTICK.lastIndex = start
    cursor[1] = STAR_OR_BACKTICK.exec(text)?.index ?? text.length
  }
  return cursor[1] < end ? -1 : end
}

function tagOrCommentEnd(text: string, start: number, cursor: RawHtmlCursor): number {
  if (text.startsWith('<!--', start)) {
    if (text.startsWith('>', start + 4)) {
      return start + 5
    }
    if (text.startsWith('->', start + 4)) {
      return start + 6
    }
    if (cursor[0] < start + 4) {
      const close = text.indexOf('-->', start + 4)
      cursor[0] = close === -1 ? text.length : close
    }
    return cursor[0] === text.length ? -1 : cursor[0] + 3
  }
  OPEN_TAG.lastIndex = start
  return OPEN_TAG.test(text) ? OPEN_TAG.lastIndex : -1
}
