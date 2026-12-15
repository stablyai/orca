// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { codeBlockMarkdown } from './html-code-block-markdown'
import { markdownToHtml } from './markdown-to-html'
import { currentMarkdown } from '../editing/editor-content'
import { createRichMarkdownEditorScope } from '../document/document-scope'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { quietRichMarkdownEditorHost } from '../document/rich-markdown-editor-host.test-support'
import { startEditorSurface } from '../editing/editor-surface'

function surface(markdown: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  editor.innerHTML = markdownToHtml(scope, markdown)
  return scope
}

it.each([
  ['one blank line', '```\nconst x = 1\n\n```'],
  ['two blank lines', '```\nconst x = 1\n\n\n```']
])('keeps %s inside a saved code block', (_name, markdown) => {
  expect(currentMarkdown(surface(markdown))).toBe(markdown)
})

it('drops a trailing <br> caret placeholder while keeping source newlines', () => {
  const pre = document.createElement('pre')
  pre.setAttribute('data-language', 'js')
  const code = document.createElement('code')
  code.textContent = 'const x = 1\n'
  code.append(document.createElement('br'))
  pre.append(code)
  expect(codeBlockMarkdown(pre)).toBe('```js\nconst x = 1\n\n```')
})
