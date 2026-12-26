// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

it.each([
  ['a paragraph', 'Write &amp;lt; to get a less-than sign', 'Write &lt; to get a less-than sign'],
  ['bold text', '**&amp;amp;**', '&amp;'],
  ['a link label', '[a &amp;lt; b](https://x.y)', 'a &lt; b'],
  ['a table cell', '| a |\n| --- |\n| &amp;gt; |', 'a&gt;'],
  ['a list item', '- item &amp;quot;', 'item &quot;'],
  ['a numeric reference', 'Use &amp;#60; here', 'Use &#60; here']
])('keeps a character reference spelled out in %s through saves', (_where, markdown, shown) => {
  const first = surface(markdown)
  expect(first.editor.textContent).toBe(shown)
  const saved = currentMarkdown(first.scope)

  const reopened = surface(saved)
  expect(reopened.editor.textContent).toBe(shown)
  expect(currentMarkdown(reopened.scope)).toBe(saved)
})

it.each([
  ['tag name', 'Use the &lt;Button&gt; component.'],
  ['placeholder', 'Set the header to &lt;your-api-key&gt;'],
  ['HTML tag at a line start', '&lt;div align="center"&gt; centers the logo'],
  ['HTML comment', 'Write &lt;!-- note --&gt; to hide a line'],
  ['email address', 'Ask the maintainers &lt;team@example.com&gt;'],
  ['tag in numeric references', 'Press &#60;kbd&#x3E; keys']
])('keeps an escaped %s escaped through saves', (_what, markdown) => {
  expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
})
