// @vitest-environment happy-dom
// Guards saving piped citation tables: escaping cell pipes parsed every citation's href and label through a template.
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownHtmlSuperscriptLinkContext } from '../citations/rich-markdown-html-superscript-link-context'

afterEach(() => {
  vi.restoreAllMocks()
})

function createCitationTableEditor(rowCount: number): Editor {
  const rows = ['| a | b |', '|---|---|']
  for (let row = 0; row < rowCount; row += 1) {
    rows.push(`| ${row} | x \\| y<sup><a href="https://example.com/${row}">${row}</a></sup> |`)
  }
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({
      codec,
      htmlSuperscriptLinks: true,
      htmlSuperscriptLinkContext: createRichMarkdownHtmlSuperscriptLinkContext({
        sourceFilePath: '',
        worktreeId: '',
        worktreeRoot: null,
        sourceOwner: { kind: 'unknown' }
      })
    }),
    content: encodeRawMarkdownHtmlForRichEditor(`${rows.join('\n')}\n`, codec, {
      htmlSuperscriptLinks: true
    }),
    contentType: 'markdown'
  })
}

it.each([100, 400])('saves %i piped citation cells without parsing a template', (rowCount) => {
  const editor = createCitationTableEditor(rowCount)
  try {
    const createElement = vi.spyOn(document, 'createElement')

    const markdown = editor.getMarkdown()

    expect(markdown).toContain(`| x \\| y<sup><a href="https://example.com/${rowCount - 1}">`)
    const createdTags = createElement.mock.calls.map(([tagName]): string => tagName)
    expect(createdTags.filter((tagName) => tagName === 'template')).toHaveLength(0)
  } finally {
    editor.destroy()
  }
})
