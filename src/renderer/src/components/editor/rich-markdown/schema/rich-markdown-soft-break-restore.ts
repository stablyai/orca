import { Fragment, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { isHtmlLineBreak } from '../raw-source/raw-markdown-html-source-dom'

export type TextRange = { from: number; to: number }
/** Replace `from`..`to` of the reparsed text with `text`, the whitespace the document had there. */
export type SoftBreakRestore = TextRange & { text: string }
/** The character on each side of the reparsed range in its paragraph, '' at the paragraph's edge. */
export type RangeNeighbors = { left: string; right: string }

// Stands for an inline leaf so text offsets stay equal to document positions.
const INLINE_LEAF = '\ufffc'
// Stands for a hard break or `<br>`, which ends its line: a plain space beside it does not show, as at the paragraph's edge.
const HARD_BREAK = '\u2028'
const NBSP = '\u00a0'

function leafCharacter(leaf: ProseMirrorNode): string {
  const endsLine =
    leaf.type.name === 'hardBreak' ||
    (leaf.type.name === 'rawMarkdownHtmlInline' && isHtmlLineBreak(leaf.attrs.value))
  return endsLine ? HARD_BREAK : INLINE_LEAF
}

function isCollapsibleSpace(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code === 0x20 || code === 0x0a || code === 0x09 || code === 0xa0
}

function isVisible(text: string, index: number, { left, right }: RangeNeighbors): boolean {
  const char = index < 0 ? left : index < text.length ? text[index] : right
  return char !== '' && char !== HARD_BREAK && !isCollapsibleSpace(char, 0)
}

/** A no-break space where a plain one would show as well. */
function isLoneNoBreakSpace(text: string, index: number, neighbors: RangeNeighbors): boolean {
  return (
    text[index] === NBSP &&
    isVisible(text, index - 1, neighbors) &&
    isVisible(text, index + 1, neighbors)
  )
}

/**
 * Finds the soft line breaks and single spaces Chromium rewrote as a side effect of an edit.
 *
 * `before` is the paragraph text the document holds and `selection` the selection the edit started from. `after` is
 * the text read back from the DOM and `caret` where the edit left the selection. Text ahead of the selection and
 * text behind it is untouched by the edit, so a whitespace run there that held a line break gets it back, and so
 * does a no-break space of the file. Chromium also writes one for a plain space at the edge of a text node, such as
 * the one before inline code; that one becomes plain again.
 */
export function findRewrittenSoftBreaks(
  before: string,
  after: string,
  selection: TextRange,
  caret: TextRange,
  neighbors: RangeNeighbors = { left: '', right: '' }
): SoftBreakRestore[] {
  const restores: SoftBreakRestore[] = []
  const keep = (beforeFrom: number, beforeTo: number, afterFrom: number, afterTo: number): void => {
    const original = before.slice(beforeFrom, beforeTo)
    const isKept =
      original.includes('\n') ||
      (afterTo - afterFrom === 1 &&
        (isLoneNoBreakSpace(before, beforeFrom, neighbors) ||
          (original === ' ' && isLoneNoBreakSpace(after, afterFrom, neighbors))))
    if (isKept && original !== after.slice(afterFrom, afterTo)) {
      restores.push({ from: afterFrom, to: afterTo, text: original })
    }
  }

  // Why: a run is never matched across the selection or the caret, so whitespace typed against a break stays on
  // the side it was typed on.
  let beforeHead = 0
  let afterHead = 0
  // Where the space at each edge of the edit was in `before`: a deletion takes the characters nearest to the caret.
  let headSource = -1
  while (beforeHead < selection.from && afterHead < caret.from) {
    if (isCollapsibleSpace(before, beforeHead) && isCollapsibleSpace(after, afterHead)) {
      let beforeEnd = beforeHead + 1
      while (beforeEnd < selection.from && isCollapsibleSpace(before, beforeEnd)) {
        beforeEnd += 1
      }
      let afterEnd = afterHead + 1
      while (afterEnd < caret.from && isCollapsibleSpace(after, afterEnd)) {
        afterEnd += 1
      }
      keep(beforeHead, beforeEnd, afterHead, afterEnd)
      headSource = beforeHead
      beforeHead = beforeEnd
      afterHead = afterEnd
    } else if (before[beforeHead] === after[afterHead]) {
      beforeHead += 1
      afterHead += 1
    } else {
      break
    }
  }

  const beforeStop = Math.max(selection.to, beforeHead)
  const afterStop = Math.max(caret.to, afterHead)
  let beforeTail = before.length
  let afterTail = after.length
  let tailSource = -1
  while (beforeTail > beforeStop && afterTail > afterStop) {
    if (isCollapsibleSpace(before, beforeTail - 1) && isCollapsibleSpace(after, afterTail - 1)) {
      let beforeStart = beforeTail - 1
      while (beforeStart > beforeStop && isCollapsibleSpace(before, beforeStart - 1)) {
        beforeStart -= 1
      }
      let afterStart = afterTail - 1
      while (afterStart > afterStop && isCollapsibleSpace(after, afterStart - 1)) {
        afterStart -= 1
      }
      keep(beforeStart, beforeTail, afterStart, afterTail)
      tailSource = beforeTail - 1
      beforeTail = beforeStart
      afterTail = afterStart
    } else if (before[beforeTail - 1] === after[afterTail - 1]) {
      beforeTail -= 1
      afterTail -= 1
    } else {
      break
    }
  }
  if (caret.from === caret.to) {
    keepCaretSpaceVisible(after, caret.from, restores, neighbors)
  }
  // Why: only text typed at the caret turns the no-break space Chromium put there into a needless one.
  const typedAtCaret = selection.from === selection.to && afterHead < afterStop
  const isKeptNoBreakSpace = (source: number): boolean =>
    before[source] === NBSP && (!typedAtCaret || isLoneNoBreakSpace(before, source, neighbors))
  for (let index = Math.max(0, afterHead - 1); index <= afterTail; index += 1) {
    const source = index < afterHead ? headSource : index < afterTail ? -1 : tailSource
    if (
      isLoneNoBreakSpace(after, index, neighbors) &&
      !isKeptNoBreakSpace(source) &&
      !restores.some(({ from, to }) => from <= index && index < to)
    ) {
      restores.push({ from: index, to: index + 1, text: ' ' })
    }
  }
  return restores.sort((left, right) => left.from - right.from)
}

/**
 * Chromium writes a no-break space at the caret where a plain one would collapse, and drops collapsed whitespace on
 * the next key, joining the words around it. A restore over that no-break space moves it across the caret or gives way.
 */
function keepCaretSpaceVisible(
  after: string,
  caret: number,
  restores: SoftBreakRestore[],
  neighbors: RangeNeighbors
): void {
  const head = restores.findIndex((restore) => restore.to === caret)
  const tail = restores.findIndex((restore) => restore.from === caret)
  const isPlainSpace = (index: number): boolean =>
    isCollapsibleSpace(after, index) && after[index] !== NBSP
  if (head !== -1 && after[caret - 1] === NBSP && !restores[head].text.endsWith(NBSP)) {
    if (!isPlainSpace(caret)) {
      if (!isVisible(after, caret, neighbors)) {
        restores.splice(head, 1)
      }
      return
    }
    const moved = { from: caret, to: caret + 1, text: NBSP }
    restores.splice(tail === -1 ? restores.length : tail, 1, moved)
  } else if (tail !== -1 && after[caret] === NBSP && !restores[tail].text.startsWith(NBSP)) {
    if (head === -1 && isPlainSpace(caret - 1)) {
      restores.push({ from: caret - 1, to: caret, text: NBSP })
    } else if (
      !(after[caret - 1] === NBSP || isVisible(after, caret - 1, neighbors)) ||
      !isVisible(after, restores[tail].to, neighbors)
    ) {
      restores.splice(tail, 1)
    }
  }
}

/** Text of inline content with one character per document position, or null when a child spans several. */
export function readInlineText(content: Fragment): string | null {
  let text = ''
  for (let index = 0; index < content.childCount; index += 1) {
    const child = content.child(index)
    if (child.isText) {
      text += child.text
    } else if (child.nodeSize === 1) {
      text += leafCharacter(child)
    } else {
      return null
    }
  }
  return text
}

export function readRangeNeighbors(
  paragraph: ProseMirrorNode,
  from: number,
  to: number
): RangeNeighbors {
  const read = (start: number, end: number): string =>
    paragraph.textBetween(start, end, '', leafCharacter)
  return {
    left: from > 0 ? read(from - 1, from) : '',
    right: to < paragraph.content.size ? read(to, to + 1) : ''
  }
}

export function applyRestores(
  content: Fragment,
  restores: SoftBreakRestore[],
  schema: Schema
): Fragment {
  const children: ProseMirrorNode[] = []
  let offset = 0
  let next = 0
  content.forEach((child) => {
    const end = offset + child.nodeSize
    const source = child.text
    if (source === undefined) {
      children.push(child)
      offset = end
      return
    }
    let text = ''
    let cursor = offset
    while (next < restores.length && restores[next].from < end) {
      const restore = restores[next]
      // A run can cross a mark boundary; its text goes to the node it starts in.
      if (restore.from >= cursor) {
        text += source.slice(cursor - offset, restore.from - offset) + restore.text
      }
      cursor = Math.min(restore.to, end)
      if (restore.to > end) {
        break
      }
      next += 1
    }
    text += source.slice(cursor - offset)
    if (text) {
      children.push(schema.text(text, child.marks))
    }
    offset = end
  })
  return Fragment.fromArray(children)
}

export function mapThroughRestores(position: number, restores: SoftBreakRestore[]): number {
  let shift = 0
  for (const restore of restores) {
    if (position <= restore.from) {
      break
    }
    if (position < restore.to) {
      return restore.from + shift + restore.text.length
    }
    shift += restore.text.length - (restore.to - restore.from)
  }
  return position + shift
}
