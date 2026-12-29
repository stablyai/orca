import { Editor } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { keepLoadedCodeEmphasis } from './rich-markdown-code-emphasis'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import {
  createRichMarkdownHtmlSuperscriptLinkContext,
  type RichMarkdownHtmlSuperscriptLinkContext
} from '../citations/rich-markdown-html-superscript-link-context'
import {
  setRichMarkdownImageResolverContext,
  type RichMarkdownImageResolverContext
} from '../images/rich-markdown-image-context'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'

export type RichMarkdownReconcileSerializerContext = {
  allowTagsInDetailsCode: boolean
  htmlSuperscriptLinkContext: RichMarkdownHtmlSuperscriptLinkContext
  imageResolverContext: RichMarkdownImageResolverContext
}

/** Match live extensions, normalization and link/image context in the safety reparse; mismatches would unnecessarily canonicalize source. Return null on failure. */
export function serializeRichMarkdownForReconcile(
  content: string,
  {
    allowTagsInDetailsCode,
    htmlSuperscriptLinkContext,
    imageResolverContext
  }: RichMarkdownReconcileSerializerContext
): string | null {
  try {
    const codec = { ...createRichMarkdownEditorCodec(), allowTagsInDetailsCode }
    // Snapshot live link-classification context without subscribing the throwaway editor to it.
    const { version: _version, ...snapshot } = htmlSuperscriptLinkContext.getSnapshot()
    const context = createRichMarkdownHtmlSuperscriptLinkContext(snapshot)
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({
        codec,
        hidesIndentation: true,
        htmlSuperscriptLinks: true,
        htmlSuperscriptLinkContext: context
      }),
      content: encodeRawMarkdownHtmlForRichEditor(content, codec, { htmlSuperscriptLinks: true }),
      contentType: 'markdown',
      onBeforeCreate: ({ editor: nextEditor }) => {
        setRichMarkdownImageResolverContext(nextEditor, imageResolverContext)
      }
    })
    try {
      normalizeEmptyListItems(editor)
      keepLoadedCodeEmphasis(editor.state.doc)
      return editor.getMarkdown()
    } finally {
      editor.destroy()
    }
  } catch {
    return null
  }
}
