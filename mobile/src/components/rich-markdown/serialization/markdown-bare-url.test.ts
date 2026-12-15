// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

function links(markdown: string): Array<{ href: string | null; text: string | null }> {
  const { editor } = surface(markdown)
  return Array.from(editor.querySelectorAll('a')).map((link) => ({
    href: link.getAttribute('href'),
    text: link.textContent
  }))
}

describe('bare URLs in phone notes', () => {
  it('leaves trailing sentence punctuation and unmatched closing brackets outside the link', () => {
    expect(links('Visit https://example.com/guide.')).toEqual([
      { href: 'https://example.com/guide', text: 'https://example.com/guide' }
    ])
    expect(links('See (https://example.com/guide) and [https://example.com/a] here')).toEqual([
      { href: 'https://example.com/guide', text: 'https://example.com/guide' },
      { href: 'https://example.com/a', text: 'https://example.com/a' }
    ])
    expect(links('See https://example.com/guide, then https://x.test/a; done!')).toEqual([
      { href: 'https://example.com/guide', text: 'https://example.com/guide' },
      { href: 'https://x.test/a', text: 'https://x.test/a' }
    ])
    expect(links('Read https://x.test/a?! and https://x.test/b).')).toEqual([
      { href: 'https://x.test/a', text: 'https://x.test/a' },
      { href: 'https://x.test/b', text: 'https://x.test/b' }
    ])
  })

  it('keeps balanced parentheses that belong to the address', () => {
    expect(links('https://en.wikipedia.org/wiki/Foo_(bar)')).toEqual([
      {
        href: 'https://en.wikipedia.org/wiki/Foo_(bar)',
        text: 'https://en.wikipedia.org/wiki/Foo_(bar)'
      }
    ])
    expect(links('See (https://x.test/a_(b)) and https://x.test/a_(b)) now')).toEqual([
      { href: 'https://x.test/a_(b)', text: 'https://x.test/a_(b)' },
      { href: 'https://x.test/a_(b)', text: 'https://x.test/a_(b)' }
    ])
    expect(links('https://x.test/a_(b).')).toEqual([
      { href: 'https://x.test/a_(b)', text: 'https://x.test/a_(b)' }
    ])
  })

  it('saves the note unchanged after trimming the link address', () => {
    const markdown =
      'See (https://example.com/guide) and **https://site.test/page** .\n\nVisit https://example.com/guide.'
    const { scope } = surface(markdown)

    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it.each(['2*3 https://x.test/b** z*', '__https://x.test/b*_. z__'])(
    'keeps %s byte-identical around trailing emphasis punctuation',
    (markdown) => {
      expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
    }
  )

  it('keeps complete trailing character references inside the link', () => {
    expect(links('https://x.test/a&amp;.')).toEqual([
      { href: 'https://x.test/a&', text: 'https://x.test/a&' }
    ])
    expect(links('https://x.test/a&amp;')).toEqual([
      { href: 'https://x.test/a&', text: 'https://x.test/a&' }
    ])
  })

  it('keeps escaped emphasis delimiters inside the link', () => {
    expect(surface('*https://x.test/a\\* more*').html).toBe(
      '<p><em><a href="https://x.test/a\\*" data-bare-url="https://x.test/a\\*">https://x.test/a\\*</a> more</em></p>'
    )
  })
})
