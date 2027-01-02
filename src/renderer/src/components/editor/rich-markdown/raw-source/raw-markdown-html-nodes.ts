import { Node, type MarkdownLexerConfiguration, type MarkdownToken } from '@tiptap/core'
import {
  rawMarkdownSourceParseRules,
  renderRawMarkdownSourceHtml
} from './raw-markdown-html-source-dom'
import { tokenizeDetails } from '../details/rich-markdown-details-extension'
import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import {
  skipInlineTransportStartScan,
  type RichMarkdownEditorCodec,
  type RichMarkdownSourceKind,
  type RichMarkdownSourceTransport
} from '../document/rich-markdown-source-transport'

export function createRichMarkdownLiteral(transport: RichMarkdownSourceTransport) {
  return createRawSourceNode({
    name: 'richMarkdownLiteral',
    kind: 'literal',
    inline: true,
    transport,
    marker: 'data-rich-markdown-literal'
  })
}

export function createRawMarkdownHtmlInline(transport: RichMarkdownSourceTransport) {
  return createRawSourceNode({
    name: 'rawMarkdownHtmlInline',
    kind: 'inline-html',
    inline: true,
    transport,
    marker: 'data-raw-markdown-html-inline',
    className: 'raw-markdown-html-inline'
  })
}

function createRawSourceNode({
  name,
  kind,
  inline,
  transport,
  marker,
  className,
  tokenizeValue
}: {
  name: string
  kind: RichMarkdownSourceKind
  inline: boolean
  transport: RichMarkdownSourceTransport
  marker: string
  className?: string
  tokenizeValue?: (value: string, lexer: MarkdownLexerConfiguration) => MarkdownToken | undefined
}) {
  return Node.create({
    name,
    inline,
    group: inline ? 'inline' : 'block',
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        value: {
          default: '',
          rendered: false
        }
      }
    },

    // Placeholder tokens preserve marked’s paragraph boundaries while round-tripping raw HTML verbatim.
    markdownTokenName: name,
    markdownTokenizer: {
      name,
      level: inline ? 'inline' : 'block',
      start: inline
        ? skipInlineTransportStartScan
        : createMarkdownTokenizerStart(transport.startFor(kind)),
      tokenize(src, _tokens, lexer) {
        // Indentation left in front of a block envelope is part of its HTML line.
        const indent = inline ? '' : src.slice(0, src.search(/[^ ]|$/))
        const matched = transport.match(src.slice(indent.length), kind)
        if (!matched) {
          return undefined
        }

        const valueToken = tokenizeValue?.(matched.value, lexer)
        if (valueToken) {
          return { ...valueToken, raw: indent + matched.raw }
        }

        return {
          type: name,
          raw: indent + matched.raw,
          text: indent + matched.value,
          block: !inline
        }
      }
    },
    parseMarkdown: (token, helpers) => {
      if (token.type !== name) {
        return []
      }

      return helpers.createNode(name, {
        value: typeof token.text === 'string' ? token.text : ''
      })
    },
    renderMarkdown: (node) => (typeof node.attrs?.value === 'string' ? node.attrs.value : ''),
    renderText: ({ node }) => (typeof node.attrs.value === 'string' ? node.attrs.value : ''),

    parseHTML() {
      return rawMarkdownSourceParseRules({ inline, kind, marker, className })
    },

    renderHTML({ HTMLAttributes, node }) {
      return renderRawMarkdownSourceHtml({ inline, kind, marker, className }, HTMLAttributes, node)
    }
  })
}

export function createRawMarkdownHtmlBlock(codec: RichMarkdownEditorCodec) {
  return createRawSourceNode({
    name: 'rawMarkdownHtmlBlock',
    kind: 'block-html',
    inline: false,
    transport: codec.transport,
    marker: 'data-raw-markdown-html-block',
    className: 'raw-markdown-html-block',
    // A toggle inside a list item arrives in an envelope. Large files keep toggles as HTML.
    tokenizeValue: (value, lexer) =>
      codec.allowTagsInDetailsCode && /^<details\b/i.test(value)
        ? tokenizeDetails(value, lexer)
        : undefined
  })
}
