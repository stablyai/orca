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
