import { Fragment, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'

export type TextRange = { from: number; to: number }
/** Replace `from`..`to` of the reparsed text with `text`, the whitespace the document had there. */
export type SoftBreakRestore = TextRange & { text: string }

// Stands for an inline leaf so text offsets stay equal to document positions.
const INLINE_LEAF = '\ufffc'
const NBSP = '\u00a0'

function isCollapsibleSpace(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code === 0x20 || code === 0x0a || code === 0x09 || code === 0xa0
}

/**
 * Finds the soft line breaks Chromium rewrote as a side effect of an edit.
 *
 * `before` is the paragraph text the document holds and `selection` the selection the edit started from. `after` is
 * the text read back from the DOM and `caret` where the edit left the selection. Text ahead of the selection and
 * text behind it is untouched by the edit, so a whitespace run there that held a line break gets it back.
 */
export function findRewrittenSoftBreaks(
  before: string,
  after: string,
  selection: TextRange,
  caret: TextRange
): SoftBreakRestore[] {
  const restores: SoftBreakRestore[] = []
  const keep = (beforeFrom: number, beforeTo: number, afterFrom: number, afterTo: number): void => {
    const original = before.slice(beforeFrom, beforeTo)
    if (original.includes('\n') && original !== after.slice(afterFrom, afterTo)) {
      restores.push({ from: afterFrom, to: afterTo, text: original })
    }
  }

  // Why: a run is never matched across the selection or the caret, so whitespace typed against a break stays on
  // the side it was typed on.
  let beforeHead = 0
  let afterHead = 0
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
    keepCaretSpaceVisible(after, caret.from, restores)
  }
  return restores.sort((left, right) => left.from - right.from)
}

/**
 * Chromium writes a no-break space at the caret where a plain one would collapse, and drops collapsed whitespace on
 * the next key, joining the words around it. A restore over that no-break space moves it across the caret or gives way.
 */
function keepCaretSpaceVisible(after: string, caret: number, restores: SoftBreakRestore[]): void {
  const head = restores.findIndex((restore) => restore.to === caret)
  const tail = restores.findIndex((restore) => restore.from === caret)
  const isPlainSpace = (index: number): boolean =>
    isCollapsibleSpace(after, index) && after[index] !== NBSP
  if (head !== -1 && after[caret - 1] === NBSP && !restores[head].text.endsWith(NBSP)) {
    if (!isPlainSpace(caret)) {
      restores.splice(head, 1)
      return
    }
    const moved = { from: caret, to: caret + 1, text: NBSP }
    restores.splice(tail === -1 ? restores.length : tail, 1, moved)
  } else if (tail !== -1 && after[caret] === NBSP && !restores[tail].text.startsWith(NBSP)) {
    if (head === -1 && isPlainSpace(caret - 1)) {
      restores.push({ from: caret - 1, to: caret, text: NBSP })
    } else {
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
      text += INLINE_LEAF
    } else {
      return null
    }
  }
  return text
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
