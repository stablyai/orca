import { Markdown } from '@tiptap/markdown'
import { registerRichMarkdownBlockSource } from '../document/rich-markdown-source-blocks'
import { preserveLiteralMarkdownSource } from '../document/rich-markdown-literal-serialization'
import { preserveLiteralProseEntities } from './rich-markdown-prose-entities'
import { keepTypedMathLiteral } from './rich-markdown-inline-math'
import { separateLinkedImages } from '../links/rich-markdown-linked-image'
import { keepInlineHtmlInsideLinks } from '../links/rich-markdown-linked-html'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'

const RichMarkdownExtension = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event)
    // Empty Markdown must initialize without routing through the HTML DOM parser.
    if (
      this.editor.options.contentType === 'markdown' &&
      typeof this.editor.options.content === 'string'
    ) {
      this.editor.options.content = this.editor.schema.topNodeType.createAndFill()!.toJSON()
    }
  }
})

export function createRichMarkdownExtension(
  codec: RichMarkdownEditorCodec,
  htmlSuperscriptLinks = false,
  keepsTypedMath = false
) {
  // configure() first so extend() does not link this per-editor child onto the shared module extension.
  return RichMarkdownExtension.configure().extend({
    onBeforeCreate(event) {
      // The parent parses the initial content before its manager can be wrapped.
      codec.scopeDefinitions(() => this.parent?.(event))
      const manager = this.editor.markdown!
      const parse = manager.parse.bind(manager)
      manager.parse = (markdown) => codec.scopeDefinitions(() => parse(markdown))
      preserveLiteralProseEntities(this.editor, keepsTypedMath ? keepTypedMathLiteral : undefined)
      separateLinkedImages(this.editor)
      keepInlineHtmlInsideLinks(this.editor, codec.transport.key)
      const serialize = preserveLiteralMarkdownSource(this.editor, codec, htmlSuperscriptLinks)
      registerRichMarkdownBlockSource(this.editor, codec, htmlSuperscriptLinks, serialize)
    }
  })
}
