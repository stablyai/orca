import { Markdown } from '@tiptap/markdown'
import { Plugin } from '@tiptap/pm/state'
import { getRichMarkdownPastedText } from '../clipboard/rich-markdown-copied-text'
import { registerRichMarkdownBlockSource } from '../document/rich-markdown-source-blocks'
import { preserveLiteralMarkdownSource } from '../document/rich-markdown-literal-serialization'
import { preserveLiteralProseEntities } from './rich-markdown-prose-entities'
import { separateLinkedImages } from '../links/rich-markdown-linked-image'
import { keepInlineHtmlInsideLinks } from '../links/rich-markdown-linked-html'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'

export const RichMarkdownExtension = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event)
    // Empty Markdown must initialize without routing through the HTML DOM parser.
    if (
      this.editor.options.contentType === 'markdown' &&
      typeof this.editor.options.content === 'string'
    ) {
      this.editor.options.content = this.editor.schema.topNodeType.createAndFill()!.toJSON()
    }
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        props: {
          // A code block cannot take empty text.
          transformPastedText: (text) => getRichMarkdownPastedText(text) || text
        }
      })
    ]
  }
})

export function createRichMarkdownExtension(
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks = false
) {
  // configure() first so extend() does not link this per-editor child onto the shared module extension.
  return RichMarkdownExtension.configure().extend({
    onBeforeCreate(event) {
      this.parent?.(event)
      preserveLiteralProseEntities(this.editor)
      separateLinkedImages(this.editor)
      keepInlineHtmlInsideLinks(this.editor, codec.transport.key)
      const serialize = preserveLiteralMarkdownSource(this.editor, codec, htmlSuperscriptLinks)
      registerRichMarkdownBlockSource(this.editor, codec, htmlSuperscriptLinks, serialize)
    }
  })
}
