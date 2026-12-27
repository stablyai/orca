import type { Editor, JSONContent } from '@tiptap/core'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { reopensAsShown } from '../schema/rich-markdown-paragraph'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import type { RichMarkdownEditorCodec } from './rich-markdown-source-transport'
import {
  contentWithoutUrlEscapes,
  unescapeBareUrls,
  writeAutolinksBare
} from './rich-markdown-bare-urls'
import { prepareMarkdownCodeSpans } from './rich-markdown-code-spans'

const MAX_LITERAL_BLOCK_CODE_UNITS = 50_000
// Checking the escapes of a larger copy would take longer than a frame.
const MAX_LITERAL_COPY_CODE_UNITS = 30_000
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

// A backslash needs no escape before a character that Markdown cannot escape.
const REDUNDANT_BACKSLASH_ESCAPE = /\\\\(?=[^\n!-/:-@[-`{-~])/g

// `<` matters only where it can open a tag, comment or autolink, and `>` only at the start of a line.
const REDUNDANT_ANGLE_ENTITY =
  /&lt;(?!$|[/!?]|&gt;|[A-Za-z][\w+.-]*(?:$|[\s/:@]|&gt;))|(?<=\S)&gt;/g

// An underscore inside a word can neither open nor close emphasis.
const WORD_UNDERSCORE_ESCAPE = /(?<=[\p{L}\p{N}\p{M}])(?:\\_)+(?=[\p{L}\p{N}\p{M}])/gu

const REFERENCE_DEFINITION =
  /^(?:[ \t>*+-]|\d+[.)])*\[[^\]]{1,999}\][ \t]*:\s*\S+(?:\s+["'(].*)?[ \t]*$/m

function withoutRedundantCopyEscapes(encoded: string): string {
  return encoded
    .replace(REDUNDANT_BACKSLASH_ESCAPE, '\\')
    .replace(REDUNDANT_ANGLE_ENTITY, (entity) => (entity === '&lt;' ? '<' : '>'))
    .replace(WORD_UNDERSCORE_ESCAPE, (escaped) => escaped.replaceAll('\\', ''))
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
): (document: ProseMirrorNode, forCopy?: boolean) => string {
  const manager = editor.markdown!
  const render = manager.renderNodeToMarkdown.bind(manager)
  const saved = new WeakMap<ProseMirrorNode, { markdown: string; result: string }>()
  const copied = new WeakMap<ProseMirrorNode, { markdown: string; result: string }>()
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

  let literalUrls = false
  let copying = false
  const bareLinks = new Set<JSONContent>()
  // Depends on @tiptap/markdown's private per-text-node encoder; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parent?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  manager['encodeTextForMarkdown'] = (text: string, node: JSONContent, parent?: JSONContent) => {
    if (bareLinks.has(node)) {
      return text
    }
    const markdown = encode(text, node, parent)
    const encoded = copying && markdown !== text ? withoutRedundantCopyEscapes(markdown) : markdown
    return literalUrls ? unescapeBareUrls(encoded, node, parent) : encoded
  }

  const renderWithLiteralUrls = (renderBlock: () => string): string => {
    literalUrls = true
    try {
      return renderBlock()
    } finally {
      literalUrls = false
    }
  }

  const withLiteralUrls = (markdown: string, renderBlock: () => string): string => {
    if (!/:\/\/|www\./.test(markdown)) {
      return markdown
    }
    const candidate = renderWithLiteralUrls(renderBlock)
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
    if (!block || !/\\[_[\]~`*]/.test(markdown)) {
      return markdown
    }
    // Retain existing large paragraph/heading fidelity; cap only the expanded validation.
    const preservesBrackets =
      (node.type === 'paragraph' || node.type === 'heading') && /\\[[\]]/.test(markdown)
    if (markdown.length > MAX_LITERAL_BLOCK_CODE_UNITS && !preservesBrackets) {
      return markdown
    }
    // A copy may reuse what a save wrote, but a save never reads a copy's text.
    const cache = copying && saved.get(block)?.markdown !== markdown ? copied : saved
    const cached = cache.get(block)
    if (cached?.markdown === markdown) {
      return cached.result
    }
    let result: string | undefined
    if (copying && LITERAL_BLOCK_TYPES.has(node.type!)) {
      // One check covers most copied blocks.
      const candidate = withoutOptionalEscapes(renderWithLiteralUrls(() => render(node, ...args)))
      const reopened = reopen(candidate)
      result = reopened && reopensAsShown(reopened, block) ? candidate : undefined
    }
    result ??= withLiteralUrls(markdown, () => render(node, ...args))
    // Other blocks keep optional escapes; only inside a bare url an escape changes what is read.
    if (LITERAL_BLOCK_TYPES.has(node.type!)) {
      for (const unescape of OPTIONAL_UNESCAPES) {
        const candidate = unescape(result)
        const reopened = candidate === result ? undefined : reopen(candidate)
        // Every mark, attribute and shown text position must survive reopening this block.
        if (reopened && reopensAsShown(reopened, block)) {
          result = candidate
        }
      }
    }
    cache.set(block, { markdown, result })
    return result
  }

  const serializeDocument = (document: ProseMirrorNode): string => {
    const json = document.toJSON()
    if (copying) {
      writeAutolinksBare(json, bareLinks)
    }
    prepareMarkdownCodeSpans(json)
    const markdown = manager.serialize(json)
    if (
      !/\\[_[\]~`*]/.test(markdown) ||
      (copying && markdown.length > MAX_LITERAL_COPY_CODE_UNITS)
    ) {
      return markdown
    }
    // Reference definitions can change inline meaning across block boundaries.
    const literal = withoutOptionalEscapes(markdown)
    if (copying ? REFERENCE_DEFINITION.test(literal) : /\][ \t]*:/.test(literal)) {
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
  const serialize = (document: ProseMirrorNode, forCopy = false): string => {
    copying = forCopy
    try {
      return serializeDocument(document)
    } finally {
      copying = false
      bareLinks.clear()
    }
  }
  editor.getMarkdown = () => serialize(getRichMarkdownSerializationDocument(editor))
  return serialize
}
