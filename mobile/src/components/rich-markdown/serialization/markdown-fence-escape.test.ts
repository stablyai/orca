// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

it.each([
  '<p>``` a</p>\n<p>after</p>',
  '<p>foo<br>```js<br>bar</p>',
  '<p>foo<br>   ```js</p>',
  '<blockquote><p>``` a</p></blockquote>'
])('saves %s so fence-like backtick text reads back as text, not a fence', (html) => {
  const typed = surface('')
  typed.editor.innerHTML = html

  expect(surface(currentMarkdown(typed.scope)).html).toBe(html)
})

it('keeps an inline code span that starts with three backticks intact', () => {
  const typed = surface('')
  typed.editor.innerHTML = '<p><code>a``b</code></p>'

  const saved = currentMarkdown(typed.scope)
  expect(saved).toBe('```a``b```')
  expect(surface(saved).html).toBe('<p><code>a``b</code></p>')
})
