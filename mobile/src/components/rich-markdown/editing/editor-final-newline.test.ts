// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createRichMarkdownEditorDocument } from '../create-rich-markdown-editor-document'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { quietRichMarkdownEditorHost } from '../document/rich-markdown-editor-host.test-support'
import type { RichMarkdownEditorDocument } from '../document/document-host-seams'

let mounted: RichMarkdownEditorDocument | undefined

afterEach(() => {
  mounted?.stop()
  mounted = undefined
  document.body.innerHTML = ''
})

function open(markdown: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const changes: string[] = []
  mounted = createRichMarkdownEditorDocument(
    quietRichMarkdownEditorHost({
      postToHost: (message) => {
        if (message.type === 'change') {
          changes.push(message.markdown)
        }
      }
    })
  )
  mounted.send.setMarkdown(markdown, 1)
  const editor = document.getElementById('editor')!
  const type = (text: string) => {
    editor.querySelector('p')!.textContent = text
    editor.dispatchEvent(new Event('input'))
  }
  return { changes, type }
}

it('keeps the final newline of the note in every edit it reports', () => {
  const source = '# Title\n\nFirst line\n'
  const { changes, type } = open(source)

  type('First line, edited')
  type('First line')

  expect(changes).toEqual(['# Title\n\nFirst line, edited\n', source])
})

it('saves an edited CRLF note with CRLF line endings only', () => {
  const source =
    '---\r\ntitle: Plan\r\n---\r\n\r\n# Plan\r\n\r\nFirst line\r\n\r\n- a\r\n- b\r\n\r\n```sh\r\nnpm i\r\n```\r\n'
  const { changes, type } = open(source)

  type('First line, edited')
  type('First line')

  expect(changes).toEqual([source.replace('First line', 'First line, edited'), source])
})

it('keeps an LF body under CRLF front matter in LF', () => {
  const source = '---\r\ntitle: Plan\r\ntags: a\r\n---\r\n\r\n# Plan\n\nFirst line\n'
  const { changes, type } = open(source)

  type('First line, edited')
  type('First line')

  expect(changes).toEqual([source.replace('First line', 'First line, edited'), source])
})

it('adds no final newline to a note that had none', () => {
  const { changes, type } = open('# Title\n\nFirst line')

  type('First line, edited')

  expect(changes).toEqual(['# Title\n\nFirst line, edited'])
})

it('keeps a UTF-8 BOM out of the heading and in the saved note', () => {
  const { changes } = open('\uFEFF# Release notes\n\nFirst line\n')
  const editor = document.getElementById('editor')!
  const heading = editor.querySelector('h1')?.textContent

  editor.lastElementChild!.textContent = 'First line, edited'
  editor.dispatchEvent(new Event('input'))

  expect({ heading, changes }).toEqual({
    heading: 'Release notes',
    changes: ['\uFEFF# Release notes\n\nFirst line, edited\n']
  })
})

it('saves items taken out of a list as one paragraph each, links and wrapped lines included', () => {
  const { changes } = open('- one\n- two\n- three\n')
  const editor = document.getElementById('editor')!

  // The markup Chrome's insertUnorderedList leaves.
  editor.innerHTML =
    'call <a href="https://hotel.test/book?id=7">the hotel</a><br data-wrap-indent="0">today' +
    '<br>pack <strong>bags</strong><br><ul><li><p>three</p></li></ul>'
  editor.dispatchEvent(new Event('input'))

  expect(changes).toEqual([
    'call [the hotel](https://hotel.test/book?id=7)\ntoday\n\npack **bags**\n\n- three\n'
  ])
})

it('emits empty string when clearing an LF-terminated note, and preserves LF on re-typing', () => {
  const { changes } = open('# Title\n\nFirst line\n')
  const editor = document.getElementById('editor')!

  editor.innerHTML = '<p><br></p>'
  editor.dispatchEvent(new Event('input'))

  editor.querySelector('p')!.textContent = 'Fresh line'
  editor.dispatchEvent(new Event('input'))

  expect(changes).toEqual(['', 'Fresh line\n'])
})

it.each([
  [
    'YAML',
    '---\ntitle: Notes\ntags:\n  - mobile\n  - editor\n---\n\n# Notes\n\nFirst line\n',
    'title: Notes'
  ],
  ['CRLF YAML', '---\r\nname: my-skill\r\n---\r\n\r\nFirst line', 'name: my-skill']
])('shows %s front matter read-only and writes it back unchanged', (_format, source, field) => {
  const { changes, type } = open(source)
  const frontMatter = document.querySelector('#editor > pre[contenteditable="false"]')

  expect(frontMatter?.textContent).toContain(field)
  type('First line, edited')
  type('First line')

  expect(changes).toEqual([source.replace('First line', 'First line, edited'), source])
})

it.each([
  ['LF', '---\ntitle: Notes\n---', '---\ntitle: Notes\n---\nBody'],
  ['CRLF', '---\r\ntitle: Notes\r\n---', '---\r\ntitle: Notes\r\n---\r\nBody']
])('separates a new body from %s front matter that ends at EOF', (_format, source, expected) => {
  const { changes, type } = open(source)

  type('Body')

  expect(changes).toEqual([expected])
})

it.each([
  ['YAML', '---\n---\nVisible paragraph\n\n---\n\nLast paragraph'],
  ['TOML', '+++\n+++\nVisible paragraph\n\n+++\n\nLast paragraph']
])('keeps the paragraph after an empty %s front matter block on the surface', (_format, source) => {
  const { changes, type } = open(source)

  expect(document.getElementById('editor')!.textContent).toContain('Visible paragraph')
  type('Visible, edited')

  expect(changes).toEqual([source.replace('Visible paragraph', 'Visible, edited')])
})
