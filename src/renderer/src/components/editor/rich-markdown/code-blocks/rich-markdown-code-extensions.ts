import type { AnyExtension, MarkdownToken } from '@tiptap/core'
import { Code } from '@tiptap/extension-code'
import { RichMarkdownCodeBlock } from './RichMarkdownCodeBlock'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { positionStableNodeViewUpdate } from '../schema/position-stable-node-view-update'
import { RichMarkdownCodeBlockLowlight } from './rich-markdown-lowlight'
import type {
  RichMarkdownEditorCodec,
  RichMarkdownSourceTransport
} from '../document/rich-markdown-source-transport'
import { parseHtmlSuperscriptLinkPayload } from '../citations/rich-markdown-html-superscript-link'

function readCodeSource(source: string, transport: RichMarkdownSourceTransport) {
  const html = transport.match(source, 'inline-html') ?? transport.match(source, 'block-html')
  if (html) {
    return html
  }
  const link = transport.match(source, 'document-link')
  if (link) {
    return { raw: link.raw, value: `[[${link.value}]]` }
  }
  const citation = transport.match(source, 'html-superscript-link')
  const parsed = citation && parseHtmlSuperscriptLinkPayload(citation.value)
  return citation && parsed ? { raw: citation.raw, value: parsed.source } : null
}

// Marked knows the final code boundaries after stripping list and blockquote prefixes.
function restoreMarkdownCodeSource(
  token: MarkdownToken,
  codec: RichMarkdownEditorCodec
): MarkdownToken {
  const { text } = token
  if (!text || codec.hasAuthoredEnvelopes) {
    return token
  }
  const { transport } = codec
  const prefix = transport.authoredPrefix
  let start = text.indexOf(prefix)
  if (start === -1) {
    return token
  }

  let result = ''
  let copied = 0
  while (start !== -1) {
    const envelope = readCodeSource(text.slice(start), transport)
    if (!envelope) {
      start = text.indexOf(prefix, start + prefix.length)
      continue
    }
    result += text.slice(copied, start) + envelope.value.replaceAll('\r\n', '\n')
    copied = start + envelope.raw.length
    start = text.indexOf(prefix, copied)
  }
  return { ...token, text: result + text.slice(copied) }
}

export function createRichMarkdownCodeExtensions(codec: RichMarkdownEditorCodec): AnyExtension[] {
  return [
    Code.configure().extend({
      // Permit linked code labels while keeping emphasis marks excluded.
      excludes: 'code bold italic strike underline',
      parseMarkdown(token, helpers) {
        return Code.config.parseMarkdown?.(restoreMarkdownCodeSource(token, codec), helpers) ?? []
      }
    }),
    RichMarkdownCodeBlockLowlight.configure({ defaultLanguage: null }).extend({
      parseMarkdown(token, helpers) {
        return (
          RichMarkdownCodeBlockLowlight.config.parseMarkdown?.(
            restoreMarkdownCodeSource(token, codec),
            helpers
          ) ?? []
        )
      },
      addNodeView() {
        // This component never reads getPos; earlier typing must not rerender it merely by shifting its position.
        return ReactNodeViewRenderer(RichMarkdownCodeBlock, {
          update: positionStableNodeViewUpdate
        })
      }
    })
  ]
}
