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

type VisibleTextOptions = { paragraphWhitespace?: 'collapse' | 'soft-breaks' }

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
  const paragraphWhitespace = options?.paragraphWhitespace
  let paragraphText: { from: number; to: number; parts: string[] } | undefined
  let stopped = false
  let sawVisibleBlock = false
  const flushParagraphText = () => {
    if (paragraphText) {
      const { from: paragraphFrom, parts } = paragraphText
      paragraphText = undefined
      stopped = !visitCollapsedWhitespace(parts.join(''), paragraphFrom, true, visit)
    }
  }
  const inspect = (
    node: ProseMirrorNode,
    pos: number,
    parent: ProseMirrorNode | null = null,
    index = 0
  ) => {
    if (stopped) {
      return false
    }
    const normalizesWhitespace =
      paragraphWhitespace !== undefined &&
      node.isText &&
      parent?.type.name === 'paragraph' &&
      !node.marks.some((mark) => mark.type.name === 'code')
    if (paragraphText && (!normalizesWhitespace || paragraphText.to !== pos)) {
      flushParagraphText()
      if (stopped) {
        return false
      }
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
      if (normalizesWhitespace) {
        if (paragraphWhitespace === 'collapse') {
          // A visible space can span adjacent text nodes with different marks.
          paragraphText ??= { from: segmentFrom, to: segmentTo, parts: [] }
          paragraphText.to = segmentTo
          paragraphText.parts.push(visible)
          return true
        }
        if (visible.includes('\n')) {
          stopped = !visitCollapsedWhitespace(visible, segmentFrom, false, visit)
          return !stopped
        }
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
  if (!stopped) {
    flushParagraphText()
  }
}

function visitCollapsedWhitespace(
  text: string,
  from: number,
  collapseHorizontalWhitespace: boolean,
  visit: (segment: Omit<RichMarkdownVisibleTextSegment, 'visibleFrom' | 'visibleTo'>) => boolean
): boolean {
  // Consume horizontal runs even in soft-break mode to avoid retrying each start of a long run.
  const runs = collapseHorizontalWhitespace ? /[ \t\n]{2,}|[\t\n]/g : /[ \t]*\n[ \t]*|[ \t]+/g
  let offset = 0
  for (const { 0: whitespace, index: runFrom } of text.matchAll(runs)) {
    if (!collapseHorizontalWhitespace && !whitespace.includes('\n')) {
      continue
    }
    const runTo = runFrom + whitespace.length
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
