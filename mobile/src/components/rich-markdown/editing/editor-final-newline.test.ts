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

it('adds no final newline to a note that had none', () => {
  const { changes, type } = open('# Title\n\nFirst line')

  type('First line, edited')

  expect(changes).toEqual(['# Title\n\nFirst line, edited'])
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
