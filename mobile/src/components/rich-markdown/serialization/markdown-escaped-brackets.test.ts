// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

it('keeps an escaped closing bracket in a link label and image alt through save and reopen', () => {
  const markdown = [
    '[a \\] b](https://x.com)',
    '![f \\] g](https://x.com/b.png)',
    '[![c \\] d](https://x.com/c.png) e](https://y.com)'
  ].join('\n\n')
  const { scope, editor } = surface(markdown)

  const links = editor.querySelectorAll('a:not([data-bare-url])')
  expect(Array.from(links, (link) => [link.getAttribute('href'), link.textContent])).toEqual([
    ['https://x.com', 'a \\] b'],
    ['https://y.com', ' e']
  ])
  const images = editor.querySelectorAll('img')
  expect(Array.from(images, (image) => image.getAttribute('alt'))).toEqual(['f \\] g', 'c \\] d'])
  expect(images[1]!.parentElement).toBe(links[1])

  const saved = currentMarkdown(scope)
  expect(saved).toBe(
    '[a \\] b](https://x.com)\n\n' +
      '![f \\&#93; g](https://x.com/b.png)\n\n' +
      '[![c \\&#93; d](https://x.com/c.png) e](https://y.com)'
  )
  const reopened = surface(saved)
  expect(
    Array.from(reopened.editor.querySelectorAll('img'), (image) => image.getAttribute('alt'))
  ).toEqual(['f \\] g', 'c \\] d'])
  expect(currentMarkdown(reopened.scope)).toBe(saved)
  expect(
    surface('[a \\\\] b](https://x.com)').editor.querySelector('a:not([data-bare-url])')
  ).toBeNull()
})
