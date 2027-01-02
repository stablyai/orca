import { Extension, type AnyExtension } from '@tiptap/core'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import type { RichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'

// Highlighting blocks the paste or key press that changed the code: 8 KB takes about 10 ms.
const MAX_HIGHLIGHTED_CODE = 8192

/** GitHub has no `++underline++`; Tiptap's reader pairs the `++` of C++ with a later one, even in code. */
const LiteralPlusRun = Extension.create({
  name: 'literalPlusRun',
  markdownTokenizer: {
    name: 'literalPlusRun',
    level: 'inline',
    start: (source) => source.indexOf('++'),
    tokenize(source) {
      const run = /^\+{2,}/.exec(source)?.[0]
      return run ? { type: 'text', raw: run, text: run } : undefined
    }
  }
})

export function createGitHubComposerExtensions(codec: RichMarkdownEditorCodec): AnyExtension[] {
  return [
    ...createRichMarkdownExtensions({
      codec,
      allowBase64Images: false,
      imageErrorLink: true,
      maxHighlightedCode: MAX_HIGHLIGHTED_CODE
    }),
    LiteralPlusRun
  ]
}
