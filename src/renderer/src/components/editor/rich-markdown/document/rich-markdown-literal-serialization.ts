import type { Editor, JSONContent } from '@tiptap/core'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { reopensAsShown } from '../schema/rich-markdown-paragraph'
import { withNumberedTasksAsText } from '../lists/rich-markdown-ordered-task-list'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { contentWithoutUrlEscapes, unescapeBareUrls } from './rich-markdown-bare-urls'
import { withReadableCodeEmphasis } from './rich-markdown-code-emphasis'
import { prepareMarkdownCodeSpans } from './rich-markdown-code-spans'
import { appendUsedDefinitions } from './rich-markdown-reference-definitions'

const ESCAPE_OR_CODE_SPAN = /\\.|(`+)(?!`).*?(?<!`)\1(?!`)/gs
const MAX_LITERAL_BLOCK_CODE_UNITS = 50_000
// Smaller: one overlap renders and parses its whole list again after every edit.
const MAX_EMPHASIS_BLOCK_CODE_UNITS = 16_000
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

// Tiptap writes the rest of a partly overlapping italic or bold run as HTML, which this editor reopens as raw tags.
const HTML_EMPHASIS = /<(?:em|strong)>/
const OPTIONAL_ESCAPE = /\\[_[\]~`*]/

/** Everything a block shows. Marks on spaces are left out: the serializer moves edge spaces out of bold and italic. */
function shownContent(block: ProseMirrorNode): string {
  const parts = [JSON.stringify([block.type.name, block.attrs])]
  let previousMarks: string | undefined
  block.descendants((node) => {
    if (!node.isText) {
      previousMarks = undefined
      parts.push(JSON.stringify([node.type.name, node.attrs, node.marks]))
      return
    }
    const marks = JSON.stringify(node.marks)
    for (const piece of node.text!.split(/(\s+)/)) {
      if (piece.trim() && marks !== previousMarks) {
        parts.push(marks)
        previousMarks = marks
      }
      parts.push(piece)
    }
  })
  return parts.join('')
}

const OPTIONAL_UNESCAPES = [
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
): (document: ProseMirrorNode) => string {
  const manager = editor.markdown!
  const render = manager.renderNodeToMarkdown.bind(manager)
  const cache = new WeakMap<ProseMirrorNode, { markdown: string; result: string }>()
  let blocks: Map<JSONContent, ProseMirrorNode> | undefined

  const reopen = (markdown: string): ProseMirrorNode | undefined => {
    try {
      // Parse with a trailing newline so continuation-line fences interrupt as in a full document.
      const { content } = manager.parse(
        encodeRawMarkdownHtmlForRichEditor(`${markdown}\n`, codec, { htmlSuperscriptLinks })
      )
      return content?.length === 1 ? editor.schema.nodeFromJSON(content[0]) : undefined
    } catch {
      // Keep escapes when a custom parser cannot prove equivalence.
      return undefined
    }
  }

  const numberedTasksAsText = (block: ProseMirrorNode): ProseMirrorNode =>
    withNumberedTasksAsText(editor.schema.topNodeType.create(null, block))

  let literalUrls = false
  // Depends on @tiptap/markdown's private per-text-node encoder; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parent?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  manager['encodeTextForMarkdown'] = (text: string, node: JSONContent, parent?: JSONContent) => {
    const encoded = encode(text, node, parent)
    return literalUrls ? unescapeBareUrls(encoded, node, parent) : encoded
  }

  let markdownEmphasisOnly = false
  let wroteHtmlEmphasis = false
  // Also private to @tiptap/markdown; recheck on upgrade.
  const htmlReopenTags: (markType: string) => { open: string; close: string } | undefined =
    manager['getHtmlReopenTags'].bind(manager)
  manager['getHtmlReopenTags'] = (markType: string) => {
    const tags = markdownEmphasisOnly ? undefined : htmlReopenTags(markType)
    wroteHtmlEmphasis ||= tags !== undefined
    return tags
  }

  const renderWithoutHtmlEmphasis = (renderBlock: () => string): string => {
    markdownEmphasisOnly = true
    try {
      return renderBlock()
    } finally {
      markdownEmphasisOnly = false
    }
  }

  const withLiteralUrls = (markdown: string, renderBlock: () => string): string => {
    if (!/:\/\/|www\./.test(markdown)) {
      return markdown
    }
    literalUrls = true
    let candidate = markdown
    try {
      candidate = renderBlock()
    } finally {
      literalUrls = false
    }
    if (candidate === markdown) {
      return markdown
    }
    // A table is written between newlines, and the last one would add an empty paragraph.
    const [escaped, literal] = [markdown, candidate].map((source) =>
      reopen(source.replace(/^\n|\n$/g, ''))
    )
    return escaped &&
      literal &&
      contentWithoutUrlEscapes(escaped) === contentWithoutUrlEscapes(literal)
      ? candidate
      : markdown
  }

  manager.renderNodeToMarkdown = (node, ...args) => {
    const markdown = render(node, ...args)
    const block = blocks?.get(node)
    if (!block) {
      return markdown
    }
    const hasHtmlEmphasis =
      markdown.length <= MAX_EMPHASIS_BLOCK_CODE_UNITS && HTML_EMPHASIS.test(markdown)
    if (!hasHtmlEmphasis && !OPTIONAL_ESCAPE.test(markdown)) {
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
    let renderBlock = () => render(node, ...args)
    if (hasHtmlEmphasis) {
      const renderMarked = renderBlock
      const candidate = renderWithoutHtmlEmphasis(renderMarked)
      // Beside punctuation the markers merge into a run that CommonMark readers, such as the preview, pair differently.
      const reopened =
        candidate === markdown || candidate.includes('****')
          ? undefined
          : reopen(candidate.replace(/^\n|\n$/g, ''))
      // Inside a word the Markdown markers can pair up differently, so there the tags stay.
      if (reopened && shownContent(reopened) === shownContent(block)) {
        result = candidate
        renderBlock = () => renderWithoutHtmlEmphasis(renderMarked)
      }
    }
    result = withLiteralUrls(result, renderBlock)
    // Other blocks keep optional escapes; only inside a bare url an escape changes what is read.
    if (LITERAL_BLOCK_TYPES.has(node.type!)) {
      for (const unescape of OPTIONAL_UNESCAPES) {
        const candidate = unescape(result)
        const reopened = candidate === result ? undefined : reopen(candidate)
        // Every mark, attribute and shown text position must survive reopening this block.
        if (
          reopened &&
          (reopensAsShown(reopened, block) ||
            reopensAsShown(numberedTasksAsText(reopened), numberedTasksAsText(block)))
        ) {
          result = candidate
        }
      }
    }
    cache.set(block, { markdown, result })
    return result
  }

  let escapedMarkdown = ''
  const write = (document: ProseMirrorNode): string => {
    const json = document.toJSON()
    prepareMarkdownCodeSpans(json)
    wroteHtmlEmphasis = false
    const markdown = appendUsedDefinitions(manager.serialize(json), document)
    escapedMarkdown = markdown
    if (!wroteHtmlEmphasis && !OPTIONAL_ESCAPE.test(markdown)) {
      return markdown
    }
    // Reference definitions can change inline meaning across block boundaries.
    if (/\][ \t]*:/.test(withoutOptionalEscapes(markdown))) {
      return markdown
    }
    blocks = new Map()
    json.content?.forEach((node: JSONContent, index: number) => {
      blocks!.set(node, document.child(index))
    })
    try {
      return manager.serialize(json)
    } finally {
      blocks = undefined
    }
  }
  const reopenBlock = (block: ProseMirrorNode): ProseMirrorNode | undefined => {
    const markdown = write(editor.schema.topNodeType.create(null, block))
    // The preview pairs a joined run of four or more differently.
    return escapedMarkdown.replace(ESCAPE_OR_CODE_SPAN, '`').includes('****')
      ? undefined
      : reopen(markdown)
  }
  const serialize = (document: ProseMirrorNode): string =>
    write(withReadableCodeEmphasis(document, reopenBlock))
  editor.getMarkdown = () => serialize(getRichMarkdownSerializationDocument(editor))
  return serialize
}
