import type { PhrasingContent, Root } from 'mdast'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { rereadMarkdownNode, shiftMarkdownPositions } from './markdown-block-tree'
import type { MarkdownBlock, MarkdownBlockSplit } from './markdown-top-level-blocks'

// Each reads the same after the letter that stands in for the saved part. An opener beside a word could not.
const INLINE_BOUNDARY = /[ ,.;)]/

function simpleText(value: string): boolean {
  return !/[`*_[\]~\\&$<>@:]|www\./i.test(value)
}

// Leave unresolved delimiters, references, autolinks and escapes to the full parser.
function isClosedInline(node: PhrasingContent, raw: string): boolean {
  if (node.type === 'text') {
    return simpleText(raw)
  }
  if (node.type === 'inlineCode') {
    return /^`[^`]+`$/.test(raw)
  }
  if (node.type === 'link') {
    return /^\[[^[\]`\\]*\]\([a-z0-9_:/?&.#%+=~-]+\)$/i.test(raw)
  }
  if (node.type !== 'strong' && node.type !== 'emphasis') {
    return false
  }
  const label = node.children[0]
  if (node.children.length !== 1 || label?.type !== 'text' || !simpleText(label.value)) {
    return false
  }
  const width = node.type === 'strong' ? 2 : 1
  return raw.length === label.value.length + width * 2
}

export function appendToParagraph(
  previous: MarkdownBlockSplit,
  source: string,
  math: boolean,
  parse: (source: string) => Root,
  base: number
): MarkdownBlockSplit | undefined {
  const last = previous.blocks.at(-1)
  const paragraph = last?.tree?.children[0]
  if (
    !last ||
    paragraph?.type !== 'paragraph' ||
    paragraph.position?.start.offset !== 0 ||
    paragraph.children.length < 2 ||
    last.literalMath ||
    math !== (last.end !== undefined) ||
    (last.start !== base && !(previous.tailCutConfirmed && source.endsWith('\n\n', last.start)))
  ) {
    return
  }

  const raw = source.slice(last.start)
  if (
    (!/^\p{L}/u.test(raw) && !(raw.startsWith('[') && paragraph.children[0]?.type === 'link')) ||
    /[\r\n\t\0\\$<>]/.test(raw)
  ) {
    return
  }

  let start = 0
  let cut = 0
  let kept = 0
  for (const [i, child] of paragraph.children.entries()) {
    const end = child.position?.end.offset
    if (
      child.position?.start.offset !== start ||
      !end ||
      !isClosedInline(child, last.text.slice(start, end))
    ) {
      break
    }
    start = end
    if (child.type !== 'text' && (end === raw.length || INLINE_BOUNDARY.test(raw[end]))) {
      cut = end
      kept = i + 1
    }
  }
  // The repair pass can also remove part of an unfinished link.
  if (!cut || !raw.startsWith(last.text.slice(0, cut))) {
    return
  }

  const text = last.start > 0 ? ownRetainedString(raw) : raw
  const children: PhrasingContent[] = []
  for (const child of paragraph.children.slice(0, kept)) {
    const saved = rereadMarkdownNode(child, text)
    if (!saved) {
      return
    }
    children.push(saved)
  }
  // A letter keeps the suffix in a paragraph. The character at the cut keeps its inline context.
  const tree = parse(`x${text.slice(cut)}`)
  const tail = tree.children[0]
  if (tree.children.length !== 1 || tail?.type !== 'paragraph' || !tail.position) {
    return
  }
  const first = tail.children[0]
  if (first?.type !== 'text' || !first.value.startsWith('x') || !first.position) {
    return
  }
  shiftMarkdownPositions(tail, 1 - cut, 0, 1 - cut)
  first.value = first.value.slice(1)
  first.position.start = { line: 1, column: cut + 1, offset: cut }
  tail.position.start = { ...paragraph.position.start }
  tail.children = children.concat(tail.children.slice(first.value ? 0 : 1))
  const block: MarkdownBlock = {
    ...last,
    text,
    ...(math ? { end: source.length } : {}),
    tree: { type: 'root', children: [tail] }
  }
  return { ...previous, source, blocks: [...previous.blocks.slice(0, -1), block] }
}
