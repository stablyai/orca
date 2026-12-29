import type { JSONContent } from '@tiptap/core'
import { Fragment, type Mark, type Node as ProseMirrorNode } from '@tiptap/pm/model'

const EMPHASIS_MARKS = new Set(['bold', 'italic', 'strike'])
// Each try renders and parses the paragraph once more after an edit, so long or dense ones get fewer.
const MAX_TRIES = 24
const MAX_TRIED_COST = 5_000
const COST_PER_NODE = 40
const LETTER_OR_MARKER = /[^\s\p{P}\p{S}]|[*_~\\]/u

function hasSameMark(
  node: JSONContent,
  { type, attrs }: { type: string; attrs?: object }
): boolean {
  const other = node.marks?.find((mark) => mark.type === type)
  return other !== undefined && JSON.stringify(other.attrs) === JSON.stringify(attrs)
}

/**
 * Tiptap leaves an inner mark open when an outer one ends before it. In this temporary serialization
 * document a differing attribute makes the inner mark close first and open again.
 */
export function nestMarksAroundCode(nodes: JSONContent[]): void {
  const isEmphasizedCode = ({ marks }: JSONContent): boolean =>
    marks !== undefined &&
    marks.some(({ type }) => type === 'code') &&
    marks.some(({ type }) => EMPHASIS_MARKS.has(type))
  if (!nodes.some(isEmphasizedCode)) {
    return
  }
  let open: { type: string; attrs?: object }[] = []
  for (const [index, node] of nodes.entries()) {
    open = node.type === 'hardBreak' ? [] : open.filter((mark) => hasSameMark(node, mark))
    if (node.type !== 'text') {
      continue
    }
    const alreadyOpen = open.length
    if (node.text?.trim() || node.marks?.some(({ type }) => type === 'code')) {
      open.push(
        ...(node.marks ?? []).filter(
          ({ type }) => type !== 'code' && !open.some((mark) => mark.type === type)
        )
      )
    }
    // Marks that end together are closed in this order, starting from the last one.
    const depth = ({ type }: { type: string }): number =>
      type === 'code' ? open.length : open.findIndex((mark) => mark.type === type)
    node.marks = node.marks?.toSorted((left, right) => depth(left) - depth(right))

    const next = nodes[index + 1]
    const outerEnd = next?.type === 'text' ? open.findIndex((mark) => !hasSameMark(next, mark)) : -1
    // Tiptap itself nests a mark that opens on the text where an outer one ends.
    const inner = outerEnd < 0 ? [] : open.slice(outerEnd + 1, alreadyOpen)
    for (const mark of inner) {
      for (let later = index + 1; hasSameMark(nodes[later] ?? {}, mark); later++) {
        nodes[later].marks = nodes[later].marks?.map((other) =>
          other.type === mark.type
            ? { ...other, attrs: { ...other.attrs, reopenedAt: index + 1 } }
            : other
        )
      }
    }
  }
}

function isCode(node: ProseMirrorNode): boolean {
  return node.marks.some(({ type }) => type.spec.code)
}

function isEmphasis({ type }: Mark): boolean {
  return EMPHASIS_MARKS.has(type.name)
}

function isEmphasizedCodeNode(node: ProseMirrorNode): boolean {
  return isCode(node) && node.marks.some(isEmphasis)
}

/** What a paragraph shows. Marks on spaces are left out: the serializer moves edge spaces out of emphasis. */
function shownContent(block: ProseMirrorNode): string {
  return block.children
    .flatMap((node) => {
      const marks = JSON.stringify(node.marks)
      return node.isText
        ? node.text!.split(/(\s+)/).map((piece) => (piece.trim() ? marks + piece : piece))
        : JSON.stringify(node)
    })
    .join('')
}

/** One emphasis between spaces always reads back; long lists open faster without a try for each item. */
function clearlyReadable(block: ProseMirrorNode): boolean[] {
  const outerMarks = block.children.map(({ marks }) =>
    marks.filter(({ type }) => !type.spec.code && type.name !== 'link')
  )
  return block.children.map((node, index) => {
    const [mark, ...others] = outerMarks[index]
    if (node.type.name === 'image' || node.type.name === 'hardBreak') {
      return !mark
    }
    if (
      !node.isText ||
      (isCode(node) && node.text!.includes('`')) ||
      (others.length && (outerMarks[index - 1]?.length || outerMarks[index + 1]?.length)) ||
      !outerMarks[index].every(isEmphasis)
    ) {
      return false
    }
    const before = block.maybeChild(index - 1)
    const after = block.maybeChild(index + 1)
    const [markBefore] = outerMarks[index - 1] ?? []
    const [markAfter] = outerMarks[index + 1] ?? []
    const link = node.marks.find(({ type }) => type.name === 'link')
    if (link && after && link.isInSet(after.marks) && markAfter?.type !== mark?.type) {
      return false
    }
    if (!mark) {
      return true
    }
    const opens =
      markBefore?.eq(mark) ||
      (!markBefore &&
        /(?:^|\s|(?![*_\\])\p{P})$/u.test(before?.text ?? '') &&
        (isCode(node) ? /^\S/ : /^[^\s*_~\\]/).test(node.text!))
    const closes =
      markAfter?.eq(mark) ||
      (!markAfter &&
        /^(?:$|\s|(?![*_\\])\p{P})/u.test(after?.text ?? '') &&
        (isCode(node) ? /\S$/ : /[^\s*_~\\]$/).test(node.text!))
    return opens && closes
  })
}

/** What decides how the markers of a piece are read: a letter or marker that touches it, and emphasis beside it. */
function surroundings(block: ProseMirrorNode, index: number): string {
  const before = block.maybeChild(index - 1)
  const after = block.maybeChild(index + 1)
  return JSON.stringify([
    LETTER_OR_MARKER.test(before?.text?.at(-1) ?? ''),
    LETTER_OR_MARKER.test(after?.text?.[0] ?? ''),
    ...[before, after].map((node) => node?.marks.filter(isEmphasis) ?? [])
  ])
}

function isSurroundedAsLoaded(block: ProseMirrorNode, index: number): boolean {
  const loaded = loadedPieces.get(block.child(index))
  return (
    loaded !== undefined &&
    surroundings(loaded.paragraph, loaded.index) === surroundings(block, index)
  )
}

function triedCost(block: ProseMirrorNode): number {
  return block.content.size + block.childCount * COST_PER_NODE
}

function readableTextblock(
  block: ProseMirrorNode,
  reopen: (block: ProseMirrorNode) => ProseMirrorNode | undefined
): ProseMirrorNode {
  const emphasis = block.children.flatMap((node, index) =>
    isCode(node) ? node.marks.filter(isEmphasis).map(({ type }) => `${index} ${type.name}`) : []
  )
  const isClear = emphasis.length ? clearlyReadable(block) : []
  if (isClear.every(Boolean)) {
    return block
  }
  const withEmphasis = (kept: string[]): ProseMirrorNode => {
    const keys = new Set(kept)
    const children = block.children.map((node, index) =>
      isCode(node)
        ? node.mark(
            node.marks.filter((mark) => !isEmphasis(mark) || keys.has(`${index} ${mark.type.name}`))
          )
        : node
    )
    return block.copy(Fragment.from(children))
  }
  const reads = (candidate: ProseMirrorNode): boolean => {
    // A toggle title alone does not reopen.
    const reopened = reopen(
      candidate.type.name === 'detailsSummary'
        ? candidate.type.schema.nodes.paragraph.create(null, candidate.content)
        : candidate
    )
    return reopened !== undefined && shownContent(reopened) === shownContent(candidate)
  }
  // One unclear piece can change how all emphasis that touches it is read.
  let run = 0
  const runs = block.children.map((node) => (node.marks.some(isEmphasis) ? run : ++run))
  const unclearRuns = new Set(runs.filter((_, index) => !isClear[index]))
  const clear = emphasis.filter((key) => {
    const index = Number.parseInt(key, 10)
    return !unclearRuns.has(runs[index]) || isSurroundedAsLoaded(block, index)
  })
  const cost = triedCost(block)
  if (cost > MAX_TRIED_COST) {
    // Undo makes a new paragraph that still holds loaded pieces.
    const loaded = new Set(block.children.map((node) => loadedPieces.get(node)?.paragraph))
    return [...loaded].some((paragraph) => paragraph?.eq(block)) ? block : withEmphasis(clear)
  }
  // When the paragraph does not read back for another reason, its code is not to blame.
  if (reads(block) || !reads(withEmphasis([]))) {
    return block
  }
  let tries = Math.min(MAX_TRIES, Math.ceil(MAX_TRIED_COST / cost))
  const addReadable = (kept: string[], added: string[]): string[] => {
    const both = [...kept, ...added]
    // All of it together did not read back above.
    if (both.length < emphasis.length) {
      if (!added.length || tries-- <= 0) {
        return kept
      }
      if (reads(withEmphasis(both))) {
        return both
      }
    }
    const half = added.length >> 1
    return half ? addReadable(addReadable(kept, added.slice(0, half)), added.slice(half)) : kept
  }
  return withEmphasis(
    addReadable(
      addReadable([], clear),
      emphasis.filter((key) => !clear.includes(key))
    )
  )
}

const CHECKED_TEXTBLOCKS = new Set(['paragraph', 'heading', 'detailsSummary'])
const readable = new WeakMap<ProseMirrorNode, ProseMirrorNode>()
const loadedPieces = new WeakMap<ProseMirrorNode, { paragraph: ProseMirrorNode; index: number }>()

/** Markers that came from the source need no check, so an edit elsewhere in the paragraph keeps them. */
export function keepLoadedCodeEmphasis(document: ProseMirrorNode): void {
  document.descendants((node) => {
    if (CHECKED_TEXTBLOCKS.has(node.type.name) && node.children.some(isEmphasizedCodeNode)) {
      if (triedCost(node) > MAX_TRIED_COST) {
        readable.set(node, node)
      }
      node.forEach((child, _offset, index) => loadedPieces.set(child, { paragraph: node, index }))
    }
    return !node.isTextblock
  })
}

/**
 * Markdown cannot emphasize every piece of code, e.g. not when a letter touches it. There the saved
 * text leaves the code plain, because the markers would reopen as visible text.
 */
export function withReadableCodeEmphasis(
  node: ProseMirrorNode,
  reopen: (block: ProseMirrorNode) => ProseMirrorNode | undefined
): ProseMirrorNode {
  const known = readable.get(node)
  if (known) {
    return known
  }
  let result = node
  if (CHECKED_TEXTBLOCKS.has(node.type.name)) {
    result = readableTextblock(node, reopen)
  } else if (!node.isTextblock && node.childCount) {
    const children = node.children.map((child) => withReadableCodeEmphasis(child, reopen))
    if (children.some((child, index) => child !== node.child(index))) {
      result = node.copy(Fragment.from(children))
    }
  }
  readable.set(node, result)
  return result
}
