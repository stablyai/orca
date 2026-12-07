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

function withoutOptionalEscapes(markdown: string): string {
  // Consume escaped backslashes first; underscore runs must be wholly inside a word.
  return markdown.replace(
    /\\\\|(?<=[\p{L}\p{N}\p{M}])(?:\\_)+(?=[\p{L}\p{N}\p{M}])|\\[[\]]/gu,
    (escaped) => (escaped === '\\\\' ? escaped : escaped.replace(/\\/g, ''))
  )
}

// The table renderer passes its own node as the parent of a cell's paragraphs.
const TABLE_PARENT_TYPES = new Set(['table', 'tableCell', 'tableHeader'])
const MAY_START_BLOCK = /^ {0,3}[-+#=\d]/m

// A line of a paragraph that opens a block on reparse needs its marker escaped; the escaped
// marker is all that tells `\- x` apart from a list. Only the first line can start any
// ordered list: later lines interrupt a paragraph only as `1.` (CommonMark 5.2).
function escapeBlockStartLine(line: string, first: boolean): string {
  return line
    .replace(/^( {0,3})([-+])(?=[ \t])/, '$1\\$2')
    .replace(/^( {0,3})(#{1,6})(?=[ \t]|$)/, '$1\\$2')
    .replace(first ? /^( {0,3}\d{1,9})([.)])(?=[ \t])/ : /^( {0,3}0*1)([.)])(?=[ \t])/, '$1\\$2')
    .replace(first ? /^( {0,3})(-{3,})[ \t]*$/ : /^( {0,3})(-+|=+)[ \t]*$/, '$1\\$2')
}

function escapeParagraphBlockStarts(markdown: string): string {
  if (!MAY_START_BLOCK.test(markdown)) {
    return markdown
  }
  return markdown
    .split('\n')
    .map((line, index) => escapeBlockStartLine(line, index === 0))
    .join('\n')
}

export function preserveLiteralMarkdownSource(
  editor: Editor,
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks: boolean
): void {
  const manager = editor.markdown!
  const render = manager.renderNodeToMarkdown.bind(manager)
  const cache = new WeakMap<ProseMirrorNode, { markdown: string; result: string }>()
  let blocks: Map<JSONContent, ProseMirrorNode> | undefined

  manager.renderNodeToMarkdown = (node, ...args) => {
    const rendered = render(node, ...args)
    // A table cell sits between pipes, so a leading marker there opens no block.
    const markdown =
      node.type === 'paragraph' && !TABLE_PARENT_TYPES.has(args[0]?.type ?? '')
        ? escapeParagraphBlockStarts(rendered)
        : rendered
    const block = blocks?.get(node)
    if (!block || !/\\[_[\]~`*]/.test(markdown)) {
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
    const candidates = [
      withoutOptionalEscapes,
      ...['~', '`', '*'].map(
        (character) => (source: string) =>
          source.replace(/\\([\\_~`*])/g, (escaped, value) =>
            value === character ? value : escaped
          )
      )
    ]
    for (const unescape of candidates) {
      const candidate = unescape(result)
      if (candidate === result) {
        continue
      }
      try {
        const parsed = manager.parse(
          encodeRawMarkdownHtmlForRichEditor(candidate, codec, { htmlSuperscriptLinks })
        )
        // Every mark, attribute and text position must survive reopening this block.
        if (
          parsed.content?.length === 1 &&
          editor.schema.nodeFromJSON(parsed.content[0]).eq(block)
        ) {
          result = candidate
        }
      } catch {
        // Keep escapes when a custom parser cannot prove equivalence.
      }
    }
    cache.set(block, { markdown, result })
    return result
  }

  editor.getMarkdown = () => {
    const document = getRichMarkdownSerializationDocument(editor)
    const json = document.toJSON()
    const markdown = manager.serialize(json)
    if (!/\\[_[\]~`*]/.test(markdown)) {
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
