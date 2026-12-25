import { describe, expect, it } from 'vitest'
import { normalizeMobileMarkdownPreviewHtml } from './parsing/mobile-markdown-preview-html'

describe('normalizeMobileMarkdownPreviewHtml', () => {
  it('preserves angle brackets and generics inside fenced and inline code', () => {
    expect(normalizeMobileMarkdownPreviewHtml('```html\n<div>x</div>\n```')).toBe(
      '```html\n<div>x</div>\n```'
    )
    expect(normalizeMobileMarkdownPreviewHtml('```ts\nconst x: Array<string> = []')).toBe(
      '```ts\nconst x: Array<string> = []'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Use `Array<string>` here')).toBe(
      'Use `Array<string>` here'
    )
  })

  it('strips nested HTML and SVG markup without leaking tag variants', () => {
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<p>Logo<svg viewBox="0 0 1 1"><g><path d="M0 > 0"/></g></svg> done</p>'
      )
    ).toBe('Logo done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg/onload=alert(1)><path/></svg> done')).toBe(
      'Logo done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg=invalid><path/></svg> done')).toBe(
      'Logo done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg=invalid>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<my-widget=invalid>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<my-widget disabled>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('<SVG><PATH/></SVG>')).toBe('')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg>Hi<path>there')).toBe('LogoHithere')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<center>Hi <font>there <marquee>now')).toBe(
      'LogoHi there now'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<my-widget>Hi</my-widget>')).toBe('Hi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<foo>Hi</foo> done')).toBe('LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('</1>Logo<svg>Hi</svg> done')).toBe('</1>LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg>Hi</svg   > done')).toBe('LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('&lt;svg&gt;&lt;path/&gt;&lt;/svg&gt;')).toBe(
      '<svg><path/></svg>'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p>Use &lt;svg&gt; icons</p>')).toBe(
      'Use <svg> icons'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p title="a > b">x</p>')).toBe('x')
    expect(normalizeMobileMarkdownPreviewHtml("<p title='a > b'>x</p>")).toBe('x')
    expect(normalizeMobileMarkdownPreviewHtml('<img alt="a > b">')).toBe('a > b')
    expect(
      normalizeMobileMarkdownPreviewHtml('<a title="a > b" href="https://example.com">link</a>')
    ).toBe('[link](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://example.com">first <a href="https://example.com">second'
      )
    ).toBe('first second')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a-widget href="https://wrong.example">custom</a-widget> <a href="https://example.com">real</a>'
      )
    ).toBe('custom [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a data-href="https://wrong.example" href="https://example.com">real</a>'
      )
    ).toBe('[real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a title="see href=https://wrong.example" href="https://example.com">real</a>'
      )
    ).toBe('[real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml('<a data-href="https://wrong.example">plain</a>')
    ).toBe('plain')
    expect(normalizeMobileMarkdownPreviewHtml('<img data-alt="wrong" alt="right">')).toBe('right')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a:widget href="https://wrong.example">custom</a:widget> <a href="https://example.com">real</a>'
      )
    ).toBe('custom [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a=invalid href="https://wrong.example">bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://wrong.example"/>bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://wrong.example">bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        'before<p title="unterminated>middle<svg><path/></svg>after'
      )
    ).toBe('beforemiddleafter')
    expect(normalizeMobileMarkdownPreviewHtml('before<p title=x<svg><path/></svg>after')).toBe(
      'beforeafter'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p>first</p><p>second')).toBe('first\nsecond')
    expect(normalizeMobileMarkdownPreviewHtml('<strong>first</strong><strong>second')).toBe(
      '**first**second'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<strong-widget>custom</strong-widget> <strong>real</strong>'
      )
    ).toBe('custom **real**')
    expect(
      normalizeMobileMarkdownPreviewHtml('Logo<strong=invalid>Hi <strong>real</strong> done')
    ).toBe('LogoHi **real** done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<strong />Hi <strong>real</strong> done')).toBe(
      'LogoHi **real** done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<strong>bad <strong>real</strong> done')).toBe(
      'bad **real** done'
    )
    expect(normalizeMobileMarkdownPreviewHtml(`${'<p>x'.repeat(4096)}</p>`)).toBe(
      `${'x'.repeat(4095)}\nx`
    )
  })

  // İ lowercases to two code units; tag offsets must still index the source text.
  it.each(['I', 'İ'])('keeps tags after %s in place', (letter) => {
    expect(normalizeMobileMarkdownPreviewHtml(`<p>${letter}stanbul</p>next`)).toBe(
      `${letter}stanbul\nnext`
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(`${letter} <a href="https://x.dev">guide</a> now`)
    ).toBe(`${letter} [guide](https://x.dev) now`)
    expect(normalizeMobileMarkdownPreviewHtml(`${letter} <b>bold</b> end`)).toBe(
      `${letter} **bold** end`
    )
  })
})
