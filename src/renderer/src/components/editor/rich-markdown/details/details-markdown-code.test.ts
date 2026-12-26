import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

const F = '```'

function roundTrip(markdown: string): { types: string[]; saved: string } {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  try {
    const types: string[] = []
    editor.state.doc.forEach((node) => types.push(node.type.name))
    return { types, saved: editor.getMarkdown() }
  } finally {
    editor.destroy()
  }
}

const toggle = (summary: string, body: string): string =>
  `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`

it('keeps a toggle editable and its code unchanged when the code looks like HTML', () => {
  const body = `Use \`</details>\` and \`<br>\`\n\n${F}html\n<p>one<br>two</p>\n<details>\n${F}`
  const { types, saved } = roundTrip(toggle('Fix', body))

  expect(types).toEqual(['details'])
  expect(saved).toContain(body)
})

it('treats a generic in summary code as text', () => {
  const { types, saved } = roundTrip(toggle('Fix `Array<string>`', 'text'))

  expect(types).toEqual(['details'])
  expect(saved).toContain('<summary>Fix `Array&lt;string&gt;`</summary>')
})

it.each([
  ['a lone backtick', 'a ` stray\n\n<div>real</div>\n\nb ` stray'],
  ['backticks in an attribute', '<a href="`">real</a> `']
])('leaves real HTML beside %s as raw source', (_name, body) => {
  expect(roundTrip(toggle('Fix', body)).types).not.toContain('details')
})
