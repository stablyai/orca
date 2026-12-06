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
  baseline?: SourceDocument
}

const contexts = new WeakMap<Editor, SourceContext>()

export function registerRichMarkdownBlockSource(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks: boolean
): void {
  contexts.set(editor, { codec, htmlSuperscriptLinks })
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
  if (
    document.childCount !== blocks.length ||
    blocks.some((block, index) => !block.node.eq(document.child(index)))
  ) {
    return null
  }
  return { source, leading, blocks }
}

export type RichMarkdownTopLevelSource = {
  /** Exact block source; empty for the parser's blank-line paragraphs. */
  source: string
  /** One-based line where `source` begins. */
  line: number
}

/** Source of each serialized top-level block, index-aligned with the editor document. */
export function readRichMarkdownTopLevelSources(
  editor: Editor,
  source: string
): RichMarkdownTopLevelSource[] | null {
  const context = contexts.get(editor)
  if (!context) {
    return null
  }
  try {
    const document = readSourceDocument(
      editor,
      context,
      source,
      getRichMarkdownSerializationDocument(editor)
    )
    if (!document) {
      return null
    }
    const sources: RichMarkdownTopLevelSource[] = []
    let line = 1 + countLineBreaks(document.leading)
    for (const block of document.blocks) {
      sources.push({ source: block.source, line })
      line += countLineBreaks(block.source) + countLineBreaks(block.separator)
    }
    return sources
  } catch {
    return null
  }
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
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
