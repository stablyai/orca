import type { Fragment, Node as ProseMirrorNode } from '@tiptap/pm/model'

type RichMarkdownVisibleTextContainer = ProseMirrorNode | Fragment

export type RichMarkdownVisibleTextSegment = {
  kind: 'text' | 'read-only-atom' | 'separator'
  text: string
  from: number
  to: number
  visibleFrom: number
  visibleTo: number
}

export type RichMarkdownVisibleTextMap = {
  text: string
  segments: RichMarkdownVisibleTextSegment[]
}

type VisibleTextOptions = { paragraphSoftBreaksAsSpaces?: boolean }

export function createRichMarkdownVisibleTextMap(
  doc: RichMarkdownVisibleTextContainer,
  from = 0,
  to = getContainerContentSize(doc),
  options?: VisibleTextOptions
): RichMarkdownVisibleTextMap {
  const segments: RichMarkdownVisibleTextSegment[] = []
  let text = ''
  forEachRichMarkdownVisibleTextSegment(
    doc,
    from,
    to,
    (segment) => {
      const visibleFrom = text.length
      text += segment.text
      segments.push({ ...segment, visibleFrom, visibleTo: text.length })
      return true
    },
    options
  )
  return { text, segments }
}

export function getRichMarkdownVisibleText(
  doc: RichMarkdownVisibleTextContainer,
  from = 0,
  to = getContainerContentSize(doc)
): string {
  return createRichMarkdownVisibleTextMap(doc, from, to).text
}

export function getRichMarkdownSelectionVisibleText(state: {
  doc: ProseMirrorNode
  selection: { from: number; to: number }
}): string {
  return getRichMarkdownVisibleText(state.doc, state.selection.from, state.selection.to).trim()
}

/** Share block boundaries with slice byte limits to keep visible text and size decisions consistent. */
export function isRichMarkdownVisibleBlockStart(node: ProseMirrorNode): boolean {
  return node.isTextblock || (node.isBlock && node.isLeaf)
}

export function forEachRichMarkdownVisibleTextSegment(
  doc: RichMarkdownVisibleTextContainer,
  from: number,
  to: number,
  visit: (segment: Omit<RichMarkdownVisibleTextSegment, 'visibleFrom' | 'visibleTo'>) => boolean,
  options?: VisibleTextOptions
): void {
  let stopped = false
  let sawVisibleBlock = false
  const inspect = (
    node: ProseMirrorNode,
    pos: number,
    parent: ProseMirrorNode | null = null,
    index = 0
  ) => {
    if (stopped) {
      return false
    }
    const startsVisibleBlock = isRichMarkdownVisibleBlockStart(node)
    if (startsVisibleBlock) {
      if (sawVisibleBlock) {
        stopped = !visit({ kind: 'separator', text: '\n', from: pos, to: pos })
        if (stopped) {
          return false
        }
      }
      sawVisibleBlock = true
      if (node.isTextblock) {
        return true
      }
    }
    let visible = ''
    let segmentFrom = pos
    let segmentTo = pos + node.nodeSize
    let kind: RichMarkdownVisibleTextSegment['kind'] = 'text'
    if (node.isText) {
      const source = node.text ?? ''
      const startOffset = Math.max(0, from - pos)
      const endOffset = Math.min(source.length, to - pos)
      if (endOffset <= startOffset) {
        return
      }
      visible = source.slice(startOffset, endOffset)
      segmentFrom = pos + startOffset
      segmentTo = pos + endOffset
      // Paragraphs are white-space: normal; each soft-break run shows as one space over its full source range.
      if (
        options?.paragraphSoftBreaksAsSpaces &&
        parent?.type.name === 'paragraph' &&
        visible.includes('\n') &&
        !node.marks.some((mark) => mark.type.name === 'code')
      ) {
        stopped = !visitCollapsedSoftBreaks(visible, segmentFrom, visit)
        return !stopped
      }
    } else if (node.isLeaf) {
      visible = getRichMarkdownLeafVisibleText(node, pos, parent, index)
      kind = node.isAtom ? 'read-only-atom' : 'text'
    } else {
      return
    }
    if (!visible) {
      return
    }
    stopped = !visit({
      kind,
      text: visible,
      from: segmentFrom,
      to: segmentTo
    })
    return !stopped
  }
  doc.nodesBetween(from, to, inspect)
}

function visitCollapsedSoftBreaks(
  text: string,
  from: number,
  visit: (segment: Omit<RichMarkdownVisibleTextSegment, 'visibleFrom' | 'visibleTo'>) => boolean
): boolean {
  let offset = 0
  // Linear scan: a /[ \t]*\n[ \t]*/g regex retries every start in a long blank run (quadratic).
  for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', offset)) {
    let runFrom = newline
    while (runFrom > offset && isSoftBreakBlank(text.charCodeAt(runFrom - 1))) {
      runFrom--
    }
    let runTo = newline + 1
    while (runTo < text.length && isSoftBreakBlank(text.charCodeAt(runTo))) {
      runTo++
    }
    if (
      runFrom > offset &&
      !visit({
        kind: 'text',
        text: text.slice(offset, runFrom),
        from: from + offset,
        to: from + runFrom
      })
    ) {
      return false
    }
    if (!visit({ kind: 'text', text: ' ', from: from + runFrom, to: from + runTo })) {
      return false
    }
    offset = runTo
  }
  return (
    offset >= text.length ||
    visit({ kind: 'text', text: text.slice(offset), from: from + offset, to: from + text.length })
  )
}

function isSoftBreakBlank(charCode: number): boolean {
  return charCode === 0x20 || charCode === 0x09
}

export function getRichMarkdownLeafVisibleText(
  node: ProseMirrorNode,
  pos: number,
  parent: ProseMirrorNode | null,
  index: number
): string {
  return (
    node.type.spec.toText?.({ node, pos, parent, index }) ?? node.type.spec.leafText?.(node) ?? ''
  )
}

function getContainerContentSize(container: RichMarkdownVisibleTextContainer): number {
  return 'nodeSize' in container ? container.content.size : container.size
}
