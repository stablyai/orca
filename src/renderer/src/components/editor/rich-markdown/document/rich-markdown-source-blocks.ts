import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { extractAbsorbedBlankLines } from '@tiptap/markdown'
import {
  encodeRawMarkdownHtmlForRichEditor,
  encodeRawMarkdownHtmlWithEnvelopeEnds
} from '../raw-source/raw-markdown-html'
import { reopensAsShown } from '../schema/rich-markdown-paragraph'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import { prepareMarkdownCodeSpans } from './rich-markdown-code-spans'
import { splitMixedListToken } from './rich-markdown-mixed-list-token'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'

export type SourceBlock = { node: ProseMirrorNode; source: string; separator: string }
type SourceDocument = { source: string; leading: string; blocks: SourceBlock[] }
export type RichMarkdownCommittedBlocks = Pick<SourceDocument, 'leading' | 'blocks'>
type SourceContext = {
  codec: RichMarkdownEditorCodec
  htmlSuperscriptLinks: boolean
  serialize: (document: ProseMirrorNode) => string
  baseline?: SourceDocument
  committed?: { source: string; document: ProseMirrorNode }
  committedBlocks?: RichMarkdownCommittedBlocks | null
}

export const sourceContexts = new WeakMap<Editor, SourceContext>()

export function registerRichMarkdownBlockSource(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks: boolean,
  serialize: SourceContext['serialize']
): void {
  sourceContexts.set(editor, { codec, htmlSuperscriptLinks, serialize })
}

/** Record the source that the editor's current document was loaded from or saved as. */
export function setRichMarkdownCommittedSource(editor: Editor, source: string): void {
  const context = sourceContexts.get(editor)
  if (context) {
    context.committed = { source, document: getRichMarkdownSerializationDocument(editor) }
    context.committedBlocks = undefined
  }
}

/** Blocks of the committed source; nodes untouched since then are the editor's own. */
export function readRichMarkdownCommittedBlocks(
  editor: Editor
): RichMarkdownCommittedBlocks | null {
  const context = sourceContexts.get(editor)
  if (!context?.committed) {
    return null
  }
  if (context.committedBlocks === undefined) {
    const { source, document } = context.committed
    context.committedBlocks = null
    try {
      const read =
        context.baseline?.source === source
          ? context.baseline
          : readSourceDocument(editor, context, source, document)
      context.committedBlocks = read && {
        leading: read.leading,
        blocks: read.blocks.map((block, index) => ({ ...block, node: document.child(index) }))
      }
    } catch {
      return null
    }
  }
  return context.committedBlocks
}

export function parse(editor: Editor, context: SourceContext, source: string): ProseMirrorNode {
  return editor.schema.nodeFromJSON(
    editor.markdown!.parse(encodeRawMarkdownHtmlForRichEditor(source, context.codec, context))
  )
}

/** `splitSoftBreaks`: `expected` shows each line of a paragraph as its own paragraph. */
export function readSourceDocument(
  editor: Editor,
  context: SourceContext,
  source: string,
  expected?: ProseMirrorNode,
  splitSoftBreaks = false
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
  const tokens = extractAbsorbedBlankLines(
    new context.codec.marked.Lexer().blockTokens(encoded)
  ).flatMap(splitMixedListToken)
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
    // A hard break keeps the next line in the same paragraph.
    const lines =
      splitSoftBreaks && token.type === 'paragraph' ? text.split(/(?<!\\| {2})\n/) : [text]
    // These spans are provisional; the assembled document must pass the full parse proof below.
    for (const [lineIndex, line] of lines.entries()) {
      if (blocks.length >= document.childCount) {
        return null
      }
      blocks.push({
        node: document.child(blocks.length),
        source: line,
        separator: lineIndex < lines.length - 1 ? '\n' : body.slice(text.length)
      })
    }
  }
  if (
    document.childCount !== blocks.length ||
    blocks.some((block, index) => !reopensAsShown(block.node, document.child(index)))
  ) {
    return null
  }
  return { source, leading, blocks }
}

export function readCanonicalBlocks(
  editor: Editor,
  context: SourceContext,
  markdown: string,
  document: ProseMirrorNode
): SourceBlock[] {
  // Not every serialization splits back into its blocks, e.g. one ending in an empty list item.
  return (
    readSourceDocument(editor, context, markdown, document, true)?.blocks ??
    document.children.map((node) => {
      const json = node.toJSON()
      prepareMarkdownCodeSpans(json)
      return { node, source: editor.markdown!.serialize(json), separator: '\n\n' }
    })
  )
}
