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

it('syncs an edited bare-URL anchor href so clicking before reopen opens the new URL', () => {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const changes: string[] = []
  const openedUrls: string[] = []
  mounted = createRichMarkdownEditorDocument(
    quietRichMarkdownEditorHost({
      postToHost: (message) => {
        if (message.type === 'change') {
          changes.push(message.markdown)
        } else if (message.type === 'openLink') {
          openedUrls.push(message.url)
        }
      }
    })
  )
  mounted.send.setMarkdown('Visit https://old.example/docs today', 1)

  const editor = document.getElementById('editor')!
  const link = editor.querySelector('a')!
  expect(link.getAttribute('href')).toBe('https://old.example/docs')

  link.textContent = 'https://new.example/guide'
  editor.dispatchEvent(new Event('input'))

  expect(changes).toEqual(['Visit https://new.example/guide today'])
  expect(link.getAttribute('href')).toBe('https://new.example/guide')
  expect(link.getAttribute('data-bare-url')).toBe('https://new.example/guide')

  link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  expect(openedUrls).toEqual(['https://new.example/guide'])
})
