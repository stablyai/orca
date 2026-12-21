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
  ['an image alt', '![alt &amp;lt;](https://x.y/a.png)', 'img', 'alt', 'alt &lt;'],
  [
    'an image source',
    '![a](https://x.y/a.png?q=&amp;lt;)',
    'img',
    'src',
    'https://x.y/a.png?q=&lt;'
  ],
  ['a link target', '[a](https://x.y/?q=&amp;lt;)', 'a', 'href', 'https://x.y/?q=&lt;']
])(
  'keeps a character reference spelled out in %s through saves',
  (_where, markdown, tag, attribute, shown) => {
    const first = surface(markdown)
    expect(first.editor.querySelector(tag)!.getAttribute(attribute)).toBe(shown)
    const saved = currentMarkdown(first.scope)

    const reopened = surface(saved)
    expect(reopened.editor.querySelector(tag)!.getAttribute(attribute)).toBe(shown)
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  }
)

it('keeps a character reference spelled out in a bare text node through saves', () => {
  const first = surface('')
  first.editor.replaceChildren(document.createTextNode('Write &lt; here'))
  const saved = currentMarkdown(first.scope)

  const reopened = surface(saved)
  expect(reopened.editor.textContent).toBe('Write &lt; here')
  expect(currentMarkdown(reopened.scope)).toBe(saved)
})

it('saves a bare ampersand without encoding it', () => {
  expect(currentMarkdown(surface('a & b').scope)).toBe('a & b')
})

it('keeps a typed code span as written through saves', () => {
  const first = surface('')
  first.editor.replaceChildren(document.createTextNode('use `&lt;` here'))
  const saved = currentMarkdown(first.scope)
  expect(saved).toBe('use `&lt;` here')

  const reopened = surface(saved)
  expect(reopened.editor.querySelector('code')!.textContent).toBe('&lt;')
  expect(currentMarkdown(reopened.scope)).toBe(saved)
})
