// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

it.each([
  'https://example.test/?x=1&amp;copy;',
  'https://example.test/?x=1&copy;',
  'https://example.test/?q=caf&eacute;',
  'docs/a&nbsp;b.md',
  'docs/a&#38;nbsp;b.md',
  'docs/a&#x26;nbsp;b.md',
  'docs/a&amp;nbsp;b&copy;.md "Title"'
])('preserves the link target %s when nearby text changes', (target) => {
  const link = '[name](' + target + ')'
  const { editor, scope } = surface(link + ' Original')
  editor.firstElementChild!.lastChild!.textContent = ' Edited'
  const saved = currentMarkdown(scope)
  expect(saved).toBe(link + ' Edited')
  expect(currentMarkdown(surface(saved).scope)).toBe(saved)
})

it('uses the edited link destination even when the original contained an escaped name', () => {
  const { editor, scope } = surface('[name](docs/a&amp;nbsp;b.md)')
  editor.querySelector('a')!.setAttribute('href', 'docs/new&copy;.md')
  expect(currentMarkdown(scope)).toBe('[name](docs/new&copy;.md)')
})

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
  ['tag in numeric references', 'Press &#60;kbd&#x3E; keys'],
  ['link address', 'Clone &lt;https://github.com/o/r.git&gt;.'],
  ['named reference', 'Write &amp;copy; for the copyright sign'],
  ['numeric ampersand before a name', 'Write &#38;nbsp; and **&amp;mdash;**'],
  ['placeholder in a URL', 'curl https://x.com/users/&lt;user-id&gt;']
])('keeps an escaped %s escaped through saves', (_what, markdown) => {
  expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
})

it.each([
  ['text before an escaped bracket', 'Use ', 'the <', 'Button> here', 'Use the &lt;Button> here'],
  ['backticks around an escaped tag', 'Use `', '<', 'Button>` here', 'Use `<Button>` here']
])('keeps the tag name visible after typing %s', (_what, before, bracket, after, saved) => {
  const { editor, scope } = surface('Use &lt;Button> here')
  const span = editor.querySelector('span')!
  span.previousSibling!.textContent = before
  span.firstChild!.textContent = bracket
  span.nextSibling!.textContent = after
  expect(currentMarkdown(scope)).toBe(saved)
})

it('keeps a tag name visible after its bracket is made bold apart from the rest', () => {
  const { editor, scope } = surface('- the &lt;br> tag')
  const span = editor.querySelector('span')!
  span.innerHTML = '<b>&lt;</b>'
  span.nextSibling!.textContent = ' tag'
  span.insertAdjacentHTML('afterend', '<b>br&gt;</b>')
  expect(currentMarkdown(scope)).toBe('- the **&lt;br>** tag')
})
