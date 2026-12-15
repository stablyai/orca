// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  openEditorSurface as surface,
  quietRichMarkdownEditorHost
} from '../document/rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorScope } from '../document/document-scope'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { currentMarkdown } from '../editing/editor-content'
import { startEditorSurface } from '../editing/editor-surface'

function typedParagraph(inner: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  editor.innerHTML = `<p>${inner}</p>`
  return { scope, html: editor.innerHTML }
}

it.each([
  ['heading', '# Title'],
  ['bullet', '- item'],
  ['numbered list', '1. item'],
  ['quote', '&gt; quote'],
  ['rule', '---'],
  ['backtick fence', '```'],
  ['table', 'a | b<br>--- | ---'],
  ['line after a break', 'intro<br>- item'],
  ['heading after a break', 'intro<br># Title']
])('keeps a typed paragraph %s as paragraph text through save and reopen', (_name, inner) => {
  const { scope, html } = typedParagraph(inner)
  const saved = currentMarkdown(scope)

  const reopened = surface(saved)
  expect(reopened.html).toBe(html)
  expect(currentMarkdown(reopened.scope)).toBe(saved)
})
