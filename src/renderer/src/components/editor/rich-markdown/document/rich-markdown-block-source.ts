import type { Editor } from '@tiptap/core'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays } from 'diff'
import { extractAbsorbedBlankLines } from '@tiptap/markdown'
import {
  encodeRawMarkdownHtmlForRichEditor,
  encodeRawMarkdownHtmlWithEnvelopeEnds
} from '../raw-source/raw-markdown-html'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'
import {
  reconcileSerializedMarkdown,
  restoreMarkdownSourceEol
} from './rich-markdown-source-reconcile'

type SourceBlock = { node: ProseMirrorNode; source: string; separator: string }
type SourceDocument = { source: string; leading: string; blocks: SourceBlock[] }
type SourceContext = {
  codec: RichMarkdownEditorCodec
  htmlSuperscriptLinks: boolean
  initialSource?: string
  readSource?: () => string
  baseline?: SourceDocument
}

const contexts = new WeakMap<Editor, SourceContext>()

export function registerRichMarkdownBlockSource(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks: boolean,
  initialSource?: string
): void {
  contexts.set(editor, { codec, htmlSuperscriptLinks, initialSource })
}

export function setRichMarkdownBlockSourceReader(editor: Editor, readSource: () => string): void {
  const context = contexts.get(editor)
  if (context) {
    context.readSource = readSource
  }
}

export type RichMarkdownSourceLineBlock = {
  startLine: number
  endLine: number
  from: number
  to: number
}

function countNewlines(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count++
  }
  return count
}

function matchesDocument(blocks: SourceBlock[], document: ProseMirrorNode): boolean {
  return (
    blocks.length === document.childCount &&
    blocks.every((block, index) => block.node.eq(document.child(index)))
  )
}

export function getRichMarkdownSourceLineBlocks(
  editor: Editor,
  sourceOverride?: string
): readonly RichMarkdownSourceLineBlock[] | null {
  const context = contexts.get(editor)
  if (!context) {
    return null
  }
  const source = sourceOverride ?? context.readSource?.() ?? context.initialSource
  if (source === undefined) {
    return null
  }
  const document = getRichMarkdownSerializationDocument(editor)
  const parsed =
    context.baseline?.source === source && matchesDocument(context.baseline.blocks, document)
      ? context.baseline
      : readSourceDocument(editor, context, source, document)
  if (!parsed) {
    return null
  }
  context.baseline = parsed
  let nextLine = 1 + countNewlines(parsed.leading)
  let nodeOffset = 0
  const blocks = parsed.blocks.map((block, index) => {
    const node = document.child(index)
    const startLine = nextLine
    const endLine = startLine + countNewlines(block.source)
    const from = nodeOffset + 1
    const to = from + Math.max(0, node.nodeSize - 1)
    nodeOffset += node.nodeSize
    nextLine = endLine + Math.max(1, countNewlines(block.separator))
    return { startLine, endLine, from, to }
  })
  return blocks.length ? blocks : [{ startLine: 1, endLine: 1, from: 1, to: 1 }]
}

function parse(editor: Editor, context: SourceContext, source: string): ProseMirrorNode {
  return editor.schema.nodeFromJSON(
    editor.markdown!.parse(encodeRawMarkdownHtmlForRichEditor(source, context.codec, context))
  )
}

function readSourceDocument(
  editor: Editor,
  context: SourceContext,
  source: string,
  expected?: ProseMirrorNode
): SourceDocument | null {
  const normalized = source.replace(/\r\n/g, '\n')
  const document = expected ?? parse(editor, context, normalized)
  // Lex like the editor: raw HTML lines become block envelopes that split Markdown tokens.
  // Reference inlining is skipped so every encoded offset maps back to the source.
  const { encoded, envelopeEnds } = encodeRawMarkdownHtmlWithEnvelopeEnds(
    normalized,
    context.codec,
    context
  )
  // Block spans are all this needs; inline lexing would only fill tokens it never reads.
  const tokens = extractAbsorbedBlankLines(new context.codec.marked.Lexer().blockTokens(encoded))
  // Definitions and custom source owners may cross token boundaries; never guess their spans.
  if (tokens.map((token) => token.raw).join('') !== encoded) {
    return null
  }
  const blocks: SourceBlock[] = []
  let leading = ''
  const lastContentIndex = tokens.findLastIndex((token) => token.type !== 'space')
  let encodedEnd = 0
  let sourceStart = 0
  let envelope = -1
  for (const [tokenIndex, token] of tokens.entries()) {
    if (token.raw === undefined) {
      return null
    }
    encodedEnd += token.raw.length
    while (envelope + 1 < envelopeEnds.length && envelopeEnds[envelope + 1].encoded <= encodedEnd) {
      envelope++
    }
    // Text after the last envelope ending at or before this token end is copied verbatim.
    const mapped = envelopeEnds[envelope] ?? { encoded: 0, source: 0 }
    const sourceEnd = mapped.source + encodedEnd - mapped.encoded
    // Only a sanity check: a wrong span is rejected later by parse(candidate).eq(document).
    if (sourceEnd < sourceStart) {
      return null
    }
    const raw = normalized.slice(sourceStart, sourceEnd)
    sourceStart = sourceEnd
    if (token.type === 'space') {
      const pieces: string[] = []
      let offset = 0
      for (const match of raw.matchAll(/\n\n/g)) {
        pieces.push(raw.slice(offset, match.index + 2))
        offset = match.index + 2
      }
      const remainder = raw.slice(offset)
      const previous = blocks.at(-1)
      if (pieces.length === 0) {
        if (previous) {
          previous.separator += remainder
        } else {
          leading += remainder
        }
        continue
      }
      const atEnd = tokenIndex > lastContentIndex
      if (previous) {
        previous.separator += pieces.shift()!
      }
      // Match the parser's implicit paragraphs, including leading/trailing blank runs.
      for (const separator of pieces) {
        blocks.push({ node: editor.schema.nodes.paragraph.create(), source: '', separator })
      }
      if (previous && atEnd) {
        blocks.push({
          node: editor.schema.nodes.paragraph.create(),
          source: '',
          separator: remainder
        })
      } else {
        blocks.at(-1)!.separator += remainder
      }
      continue
    }
    // Any non-space token may start with the gap before it (e.g. a task list); move it to the separator.
    const body = raw.replace(/^\n+/, '')
    const gap = raw.slice(0, raw.length - body.length)
    const previous = blocks.at(-1)
    if (previous) {
      previous.separator += gap
    } else {
      leading += gap
    }
    const text = body.replace(/\n+$/, '')
    if (blocks.length >= document.childCount) {
      return null
    }
    // These spans are provisional; the assembled document must pass the full parse proof below.
    blocks.push({
      node: document.child(blocks.length),
      source: text,
      separator: body.slice(text.length)
    })
  }
  if (!matchesDocument(blocks, document)) {
    return null
  }
  return { source, leading, blocks }
}

/** Reuse exact source for equal blocks, even when character-level reconciliation cannot match. */
export function reconcileRichMarkdownBlockSource(
  editor: Editor,
  originalSource: string,
  edited: string,
  roundTrip: (source: string) => string | null
): string | null {
  const context = contexts.get(editor)
  if (!context) {
    return null
  }
  try {
    const baseline =
      context.baseline?.source === originalSource
        ? context.baseline
        : readSourceDocument(editor, context, originalSource)
    if (!baseline) {
      return null
    }
    context.baseline = baseline
    const document = getRichMarkdownSerializationDocument(editor)
    const current = readSourceDocument(editor, context, edited, document)
    if (!current) {
      return null
    }
    // Bound replacement-heavy diffs; ordinary single-block edits remain linear in document size.
    const changes = diffArrays(baseline.blocks, current.blocks, {
      comparator: (before, after) => before.node.eq(after.node),
      maxEditLength: 256
    })
    if (!changes) {
      return null
    }
    const blocks: SourceBlock[] = []
    let originalIndex = 0
    let removed: SourceBlock[] = []
    for (const change of changes) {
      if (change.added) {
        for (const [index, block] of change.value.entries()) {
          const previous = removed.length === change.count ? removed[index] : undefined
          const canonical = previous ? roundTrip(previous.source) : null
          const source =
            previous && canonical !== null
              ? reconcileSerializedMarkdown({
                  originalSource: previous.source,
                  baseCanonical: canonical,
                  edited: block.source,
                  roundTrip
                })
              : block.source
          blocks.push({ ...block, source, separator: previous?.separator ?? block.separator })
        }
        removed = []
      } else if (change.removed) {
        removed = baseline.blocks.slice(originalIndex, originalIndex + change.count)
        originalIndex += change.count
      } else {
        removed = []
        blocks.push(...baseline.blocks.slice(originalIndex, originalIndex + change.count))
        originalIndex += change.count
      }
    }
    // A moved EOF block needs a separator before the next block.
    for (let index = 0; index < blocks.length - 1; index++) {
      if (!blocks[index].separator) {
        blocks[index] = { ...blocks[index], separator: '\n\n' }
      }
    }
    const assemble = () =>
      baseline.leading + blocks.map((block) => block.source + block.separator).join('')
    let candidate = assemble()
    // Validate the assembled document, including cross-block reference and delimiter interactions.
    if (!parse(editor, context, candidate).eq(document)) {
      const originalIndices = new Map(baseline.blocks.map((block, index) => [block, index]))
      for (let index = 0; index < blocks.length - 1; index++) {
        const originalIndex = originalIndices.get(blocks[index])
        const unchangedBoundary =
          originalIndex !== undefined &&
          originalIndices.get(blocks[index + 1]) === originalIndex + 1
        if (!unchangedBoundary && !blocks[index].separator.includes('\n\n')) {
          blocks[index] = { ...blocks[index], separator: '\n\n' }
        }
      }
      candidate = assemble()
      if (!parse(editor, context, candidate).eq(document)) {
        return null
      }
    }
    const result = restoreMarkdownSourceEol(candidate, originalSource)
    context.baseline = { source: result, leading: baseline.leading, blocks }
    return result
  } catch {
    return null
  }
}
