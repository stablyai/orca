import type { Editor, JSONContent } from '@tiptap/core'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'

const MAX_LITERAL_BLOCK_CODE_UNITS = 50_000
const LITERAL_BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList'
])

// A paragraph whose text starts with a block marker would reparse as a list, heading or rule without a backslash.
const BLOCK_START_MARKER = /^(?:\d{1,9}[.)]|#{1,6}|[-+*])(?:[ \t]|$)/

function startsWithBlockStartMarker(markdown: string): boolean {
  return BLOCK_START_MARKER.test(markdown)
}

function escapeBlockStart(markdown: string): string {
  const lineEnd = markdown.indexOf('\n')
  return lineEnd === -1
    ? `\\${markdown}`
    : `\\${markdown.slice(0, lineEnd)}${markdown.slice(lineEnd)}`
}

// Cheap pre-check so documents without block-start paragraphs skip the per-block reparse.
function topLevelBlocksStartWithMarker(document: ProseMirrorNode): boolean {
  for (let index = 0; index < document.childCount; index++) {
    const child = document.child(index)
    if (child.isTextblock && startsWithBlockStartMarker(child.textContent)) {
      return true
    }
  }
  return false
}

function withoutOptionalEscapes(markdown: string): string {
  // Consume escaped backslashes first; underscore runs must be wholly inside a word.
  return markdown.replace(
    /\\\\|(?<=[\p{L}\p{N}\p{M}])(?:_)+(?=[\p{L}\p{N}\p{M}])|\\[[\]]/gu,
    (escaped) => (escaped === '\\\\' ? escaped : escaped.replace(/\\/g, ''))
  )
}

const OPTIONAL_ESCAPE_CANDIDATES = [
  withoutOptionalEscapes,
  ...['~', '`', '*'].map(
    (character) => (source: string) =>
      source.replace(/\\([\\_~`*])/g, (escaped, value) => (value === character ? value : escaped))
  )
]

export function preserveLiteralMarkdownSource(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks: boolean
): void {
  const manager = editor.markdown!
  const render = manager.renderNodeToMarkdown.bind(manager)
  const cache = new WeakMap<ProseMirrorNode, { markdown: string; result: string }>()
  let blocks: Map<JSONContent, ProseMirrorNode> | undefined

  function parsesBackToBlock(markdown: string, block: ProseMirrorNode): boolean {
    try {
      const parsed = manager.parse(
        encodeRawMarkdownHtmlForRichEditor(markdown, codec, {
          htmlSuperscriptLinks
        })
      )
      // Every mark, attribute and text position must survive reopening this block.
      return parsed.content?.length === 1 && editor.schema.nodeFromJSON(parsed.content[0]).eq(block)
    } catch {
      // Keep escapes when a custom parser cannot prove equivalence.
      return false
    }
  }

  manager.renderNodeToMarkdown = (node, ...args) => {
    const markdown = render(node, ...args)
    const block = blocks?.get(node)
    if (!block) {
      return markdown
    }
    const hitsBlockStart = node.type === 'paragraph' && startsWithBlockStartMarker(markdown)
    const hasEscapes = /\\[_[\]~`*]/.test(markdown)
    if (!hitsBlockStart && !hasEscapes) {
      return markdown
    }
    // Retain existing large paragraph/heading fidelity; cap only the expanded validation.
    const preservesBrackets =
      (node.type === 'paragraph' || node.type === 'heading') && /\\[[\]]/.test(markdown)
    if (markdown.length > MAX_LITERAL_BLOCK_CODE_UNITS && !preservesBrackets) {
      return markdown
    }
    const cached = cache.get(block)
    if (cached?.markdown === markdown) {
      return cached.result
    }
    let result = markdown
    // A block marker only needs a backslash when the bare text would reparse as a block.
    if (hitsBlockStart && !parsesBackToBlock(markdown, block)) {
      const escaped = escapeBlockStart(markdown)
      if (parsesBackToBlock(escaped, block)) {
        result = escaped
      }
    }
    for (const unescape of OPTIONAL_ESCAPE_CANDIDATES) {
      const candidate = unescape(result)
      if (candidate !== result && parsesBackToBlock(candidate, block)) {
        result = candidate
      }
    }
    cache.set(block, { markdown, result })
    return result
  }

  editor.getMarkdown = () => {
    const document = getRichMarkdownSerializationDocument(editor)
    const json = document.toJSON()
    const markdown = manager.serialize(json)
    if (!/\\[_[\]~`*]/.test(markdown) && !topLevelBlocksStartWithMarker(document)) {
      return markdown
    }
    // Reference definitions can change inline meaning across block boundaries.
    if (/\][ \t]*:/.test(withoutOptionalEscapes(markdown))) {
      return markdown
    }
    blocks = new Map()
    json.content?.forEach((node, index) => {
      if (node.type && LITERAL_BLOCK_TYPES.has(node.type)) {
        blocks!.set(node, document.child(index))
      }
    })
    try {
      return manager.serialize(json)
    } finally {
      blocks = undefined
    }
  }
}
