import { Node } from '@tiptap/core'
import {
  rawMarkdownSourceParseRules,
  renderRawMarkdownSourceHtml
} from './raw-markdown-html-source-dom'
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
  className
}: {
  name: string
  kind: RichMarkdownSourceKind
  inline: boolean
  transport: RichMarkdownSourceTransport
  marker: string
  className?: string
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
      tokenize(src) {
        // Indentation left in front of a block envelope is part of its HTML line.
        const indent = inline ? '' : src.slice(0, src.search(/[^ ]|$/))
        const matched = transport.match(src.slice(indent.length), kind)
        if (!matched) {
          return undefined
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
    className: 'raw-markdown-html-block'
  }).extend({
    addAttributes() {
      return { ...this.parent?.(), definitions: { default: '', rendered: false } }
    },
    parseMarkdown: (token, helpers) => {
      const value = token.text ?? ''
      return helpers.createNode('rawMarkdownHtmlBlock', {
        value,
        definitions: codec.definitionsUsedIn(value)
      })
    },
    // Saving drops link definitions, but this source keeps its references as written.
    renderMarkdown: ({ attrs }) =>
      attrs?.definitions ? `${attrs.value.trimEnd()}\n\n${attrs.definitions}` : (attrs?.value ?? '')
  })
}
