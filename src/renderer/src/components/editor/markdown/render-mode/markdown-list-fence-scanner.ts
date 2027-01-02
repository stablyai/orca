import { HTML_BLOCK_TAG } from '#shared/markdown/markdown-code-span-scanner'
import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'

type ThematicBreakTail = {
  char: number
  start: number
  thirdFromEnd: number
}

type ListFenceState = {
  tracker: ReturnType<typeof createMarkdownFenceTracker>
  listStack: number[]
  activeFenceContainer: number
  stripActiveFence: boolean
  inParagraph: boolean
  topListItemEmpty: boolean
}

type LineScan = {
  firstPos: number
  firstColumn: number
  lineEnd: number
  kept: number
  base: number
  tail: ThematicBreakTail | null
}

const LIST_MARKER_AT = /(?:[-*+]|\d{1,9}[.)])(?=[ \t]|\r?\n|$)/y
const ORDERED_START_ONE = /^0*1[.)]$/
const SETEXT_UNDERLINE_AT = /(?:=+|-+)[ \t]*(?=\r?\n|$)/y
const NON_LIST_BLOCK_AT = new RegExp(
  [
    '#{1,6}(?:[ \\t]|(?=\\r?\\n|$))',
    '<!--',
    '<\\?',
    '<!\\[CDATA\\[',
    '<![A-Za-z]',
    `<\\/?(?:${HTML_BLOCK_TAG}|script|pre|style|textarea)(?:[ \\t/>]|(?=\\r?\\n|$))`
  ].join('|'),
  'iy'
)

function testAt(pattern: RegExp, content: string, pos: number): boolean {
  pattern.lastIndex = pos
  return pattern.test(content)
}

function scanIndent(
  content: string,
  start: number,
  end: number,
  startColumn = 0
): { pos: number; column: number } {
  let pos = start
  let column = startColumn
  while (pos < end) {
    const code = content.charCodeAt(pos)
    if (code !== 32 && code !== 9) {
      break
    }
    column += code === 9 ? 4 - (column % 4) : 1
    pos += 1
  }
  return { pos, column }
}

/** Scans backward once so thematic-break checks at any offset on the line run in O(1). */
function findThematicBreakTail(
  content: string,
  firstPos: number,
  lineEnd: number
): ThematicBreakTail | null {
  let cursor = lineEnd - 1
  while (cursor >= firstPos) {
    const code = content.charCodeAt(cursor)
    if (code !== 32 && code !== 9) {
      break
    }
    cursor -= 1
  }
  if (cursor < firstPos) {
    return null
  }
  const tailChar = content.charCodeAt(cursor)
  if (tailChar !== 45 && tailChar !== 42 && tailChar !== 95) {
    return null
  }
  let count = 0
  let thirdFromEnd = -1
  while (cursor >= firstPos) {
    const code = content.charCodeAt(cursor)
    if (code === tailChar) {
      count += 1
      if (count === 3) {
        thirdFromEnd = cursor
      }
    } else if (code !== 32 && code !== 9) {
      break
    }
    cursor -= 1
  }
  return thirdFromEnd === -1 ? null : { char: tailChar, start: cursor + 1, thirdFromEnd }
}

function isThematicBreakAt(tail: ThematicBreakTail | null, pos: number, ch: number): boolean {
  return tail !== null && ch === tail.char && pos >= tail.start && pos <= tail.thirdFromEnd
}

function findKeptListDepth(listStack: readonly number[], column: number): number {
  const last = listStack.at(-1)
  if (last === undefined || column >= last) {
    return listStack.length
  }
  let low = 0
  let high = listStack.length - 1
  while (low < high) {
    const mid = (low + high) >>> 1
    if (listStack[mid] <= column) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

function canStartListMarkerChar(code: number): boolean {
  return code === 45 || code === 42 || code === 43 || (code >= 48 && code <= 57)
}

function isInterruptingNonListBlock(
  content: string,
  pos: number,
  ch: number,
  tail: ThematicBreakTail | null
): boolean {
  return (
    ch === 62 ||
    isThematicBreakAt(tail, pos, ch) ||
    ((ch === 35 || ch === 60) && testAt(NON_LIST_BLOCK_AT, content, pos))
  )
}

function consumeInsideFence(
  state: ListFenceState,
  content: string,
  firstPos: number,
  firstColumn: number,
  lineEnd: number
): boolean | null {
  if (firstPos === lineEnd) {
    return state.stripActiveFence
  }
  if (firstColumn >= state.activeFenceContainer) {
    const strip = state.stripActiveFence
    const firstChar = content.charCodeAt(firstPos)
    if (
      firstColumn - state.activeFenceContainer <= 3 &&
      (firstChar === 96 || firstChar === 126) &&
      state.tracker.consumeRange(content, firstPos, lineEnd)
    ) {
      state.activeFenceContainer = 0
      state.stripActiveFence = true
      state.inParagraph = false
    }
    return strip
  }
  // A non-blank line shallower than the owning list item ends both the item and its fence.
  state.tracker = createMarkdownFenceTracker()
  state.activeFenceContainer = 0
  state.stripActiveFence = true
  state.inParagraph = false
  return null
}

function consumeListMarkers(
  state: ListFenceState,
  content: string,
  line: LineScan
): { pos: number; col: number; base: number; markerCount: number } {
  let pos = line.firstPos
  let col = line.firstColumn
  let base = line.base
  let markerCount = 0

  while (pos < line.lineEnd && col - base < 4) {
    const ch = content.charCodeAt(pos)
    if (!canStartListMarkerChar(ch) || isThematicBreakAt(line.tail, pos, ch)) {
      break
    }
    LIST_MARKER_AT.lastIndex = pos
    const match = content.match(LIST_MARKER_AT)
    if (!match) {
      break
    }
    const marker = match[0]
    const ordered = marker.length > 1
    const markerEndCol = col + marker.length
    const after = scanIndent(content, pos + marker.length, line.lineEnd, markerEndCol)
    const isEmpty = after.pos === line.lineEnd
    // Paragraph interruption applies only inside the active container, not when closing an earlier list.
    if (
      markerCount === 0 &&
      state.inParagraph &&
      line.kept === state.listStack.length &&
      (isEmpty || (ordered && !ORDERED_START_ONE.test(marker)))
    ) {
      break
    }
    if (markerCount === 0) {
      state.listStack.length = line.kept
    }
    markerCount += 1
    base = isEmpty || after.column - markerEndCol > 4 ? markerEndCol + 1 : after.column
    state.listStack.push(base)
    state.inParagraph = false
    state.topListItemEmpty = isEmpty
    pos = after.pos
    col = after.column
  }

  return { pos, col, base, markerCount }
}

function consumeOutsideFence(
  state: ListFenceState,
  content: string,
  firstPos: number,
  firstColumn: number,
  lineEnd: number
): boolean {
  if (firstPos === lineEnd) {
    state.inParagraph = false
    if (state.topListItemEmpty && state.listStack.length > 0) {
      state.listStack.pop()
      state.topListItemEmpty = false
    }
    return false
  }

  const kept = findKeptListDepth(state.listStack, firstColumn)
  const base = kept > 0 ? state.listStack[kept - 1] : 0
  if (firstColumn - base >= 4) {
    if (!state.inParagraph) {
      state.listStack.length = kept
      state.topListItemEmpty = false
    }
    return false
  }

  const firstChar = content.charCodeAt(firstPos)
  if (
    state.inParagraph &&
    kept === state.listStack.length &&
    (firstChar === 61 || firstChar === 45) &&
    testAt(SETEXT_UNDERLINE_AT, content, firstPos)
  ) {
    state.topListItemEmpty = false
    state.inParagraph = false
    return false
  }

  const tail = findThematicBreakTail(content, firstPos, lineEnd)
  const afterList = consumeListMarkers(state, content, {
    firstPos,
    firstColumn,
    lineEnd,
    kept,
    base,
    tail
  })
  if (afterList.pos === lineEnd || afterList.col - afterList.base >= 4) {
    if (afterList.pos < lineEnd) {
      state.topListItemEmpty = false
      state.inParagraph = false
    }
    return false
  }

  const ch = content.charCodeAt(afterList.pos)
  if ((ch === 96 || ch === 126) && state.tracker.consumeRange(content, afterList.pos, lineEnd)) {
    if (afterList.markerCount === 0) {
      state.listStack.length = kept
    }
    state.activeFenceContainer = afterList.base
    // raw-markdown-html recognizes at most one list marker on a fence opener line; keep nested ones visible.
    state.stripActiveFence = afterList.markerCount <= 1
    state.topListItemEmpty = false
    state.inParagraph = false
    return state.stripActiveFence
  }

  const isInterruptingBlock = isInterruptingNonListBlock(content, afterList.pos, ch, tail)
  if (afterList.markerCount === 0 && (isInterruptingBlock || !state.inParagraph)) {
    state.listStack.length = kept
  }
  state.topListItemEmpty = false
  state.inParagraph = !isInterruptingBlock
  return false
}

/** Tracks top-level and list-contained fenced code blocks in one pass. */
export function createListAwareFenceStripper(): (
  content: string,
  lineStart: number,
  lineEnd: number
) => boolean {
  const state: ListFenceState = {
    tracker: createMarkdownFenceTracker(),
    listStack: [],
    activeFenceContainer: 0,
    stripActiveFence: true,
    inParagraph: false,
    topListItemEmpty: false
  }

  return (content, lineStart, lineEnd) => {
    const { pos: firstPos, column: firstColumn } = scanIndent(content, lineStart, lineEnd)
    if (state.tracker.insideFence) {
      const insideResult = consumeInsideFence(state, content, firstPos, firstColumn, lineEnd)
      if (insideResult !== null) {
        return insideResult
      }
    }
    return consumeOutsideFence(state, content, firstPos, firstColumn, lineEnd)
  }
}
