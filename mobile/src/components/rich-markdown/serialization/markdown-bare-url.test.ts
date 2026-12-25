// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

// Each note is one main already saved unchanged, so it must still save byte for byte.
it('ends a bare URL link before its trailing punctuation and saves the note as written', () => {
  const notes: [markdown: string, addresses: string[]][] = [
    ['Visit https://example.com/guide.', ['https://example.com/guide']],
    [
      'See (https://example.com/guide), [https://example.com/a] or https://x.test/b?!',
      ['https://example.com/guide', 'https://example.com/a', 'https://x.test/b']
    ],
    [
      'https://en.wikipedia.org/wiki/Foo_(bar) and (https://x.test/a_(b)). Also http://[::1]',
      ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://x.test/a_(b)', 'http://[::1]']
    ],
    [
      '- **https://site.test/page.** and <https://x.test/Mr.>',
      ['https://site.test/page', 'https://x.test/Mr.']
    ],
    [
      '| https://x.test/a, |\n| --- |\n| https://x.test/b" |',
      ['https://x.test/a', 'https://x.test/b']
    ],
    // Stars and underscores that cannot close the emphasis there stay as written, not as `&#42;`.
    ['2*3 https://x.test/b** z*', ['https://x.test/b']],
    ['__https://x.test/b*_. z__', ['https://x.test/b']],
    [
      '*a https://x.test/b~~, c* and *https://x.test/a\\* more*',
      ['https://x.test/b', 'https://x.test/a\\*']
    ],
    // Text spelled like a character reference is never cut in half.
    ['https://x.test/a&amp;amp;.', ['https://x.test/a&amp;']]
  ]
  for (const [markdown, addresses] of notes) {
    const { scope, editor } = surface(markdown)
    const links = Array.from(editor.querySelectorAll('a'))

    expect(links.map((link) => link.getAttribute('href'))).toEqual(addresses)
    expect(links.map((link) => link.textContent)).toEqual(addresses)
    expect(currentMarkdown(scope)).toBe(markdown)
  }
  // Main already rewrote a reference in a bare URL as its character.
  const { scope, editor } = surface('https://x.test/a&amp;. or https://x.test/b&#46;&#x2a;')
  expect(Array.from(editor.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual([
    'https://x.test/a&',
    'https://x.test/b'
  ])
  expect(currentMarkdown(scope)).toBe('https://x.test/a&. or https://x.test/b.*')
})

// Raw, the star would close the new bold early; the reader must get the same link and tail back.
it('spells out a star after a bare URL once formatting added around it would let it close', () => {
  const { scope, editor } = surface('Tip https://x.test/b*. Next')
  const link = editor.querySelector('a')!
  const range = document.createRange()
  range.setStartBefore(link)
  range.setEnd(link.nextSibling!, 2)
  range.surroundContents(document.createElement('b'))

  const saved = currentMarkdown(scope)
  expect(saved).toBe('Tip **https://x.test/b&#42;.** Next')
  expect(surface(saved).html).toBe(
    '<p>Tip <strong><a href="https://x.test/b" data-bare-url="https://x.test/b" data-bare-url-tail="*.">https://x.test/b</a>*.</strong> Next</p>'
  )
})
