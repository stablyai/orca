import { describe, expect, it } from 'vitest'
import { plainText } from './parsing/mobile-markdown-plain-text'
import { normalizeMobileMarkdownPreviewHtml } from './parsing/mobile-markdown-preview-html'
import { parseMobileMarkdownTree } from './parsing/mobile-markdown-tree'

describe('normalizeMobileMarkdownPreviewHtml', () => {
  it('normalizes common README HTML into readable Markdown preview text', () => {
    const normalized = normalizeMobileMarkdownPreviewHtml(`
<h1 align="center">
  <a href="https://onOrca.dev"><img src="resources/build/icon.png" alt="Orca" width="64" /></a>
  Orca
</h1>

<p align="center">
  <a href="https://github.com/stablyai/orca/stargazers"><img src="https://badgen.net/github/stars/stablyai/orca" alt="GitHub stars" /></a>
  <strong>The AI Orchestrator</strong><br/>
  Run Codex side-by-side.
</p>
`)

    expect(normalized).toContain('# [Orca](https://onOrca.dev)')
    expect(normalized).toContain('[GitHub stars](https://github.com/stablyai/orca/stargazers)')
    expect(normalized).toContain('**The AI Orchestrator**')
    expect(normalized).not.toContain('<h1')
    expect(normalized).not.toContain('<img')
  })

  it('preserves documented HTML entities while normalizing preview HTML', () => {
    expect(
      normalizeMobileMarkdownPreviewHtml('<p>Use <code>&amp;lt;button&amp;gt;</code></p>')
    ).toBe('Use `&lt;button&gt;`')
  })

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

  it('preserves non-tag angle bracket prose while stripping known HTML tags', () => {
    expect(normalizeMobileMarkdownPreviewHtml('1 < 2 and 3 > 1')).toBe('1 < 2 and 3 > 1')
    expect(normalizeMobileMarkdownPreviewHtml('Array<string> in prose')).toBe(
      'Array<string> in prose'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Map<string, Array<number>> in prose')).toBe(
      'Map<string, Array<number>> in prose'
    )
    expect(normalizeMobileMarkdownPreviewHtml('type Box<T = string> = { value: T }')).toBe(
      'type Box<T = string> = { value: T }'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(
        'type Box<T extends object, Value = string> = { value: Value }'
      )
    ).toBe('type Box<T extends object, Value = string> = { value: Value }')
    expect(normalizeMobileMarkdownPreviewHtml('a<b=c>')).toBe('a<b=c>')
    expect(normalizeMobileMarkdownPreviewHtml('<T> is a type parameter')).toBe(
      '<T> is a type parameter'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<mailto:orca@example.com>')).toBe(
      '<mailto:orca@example.com>'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(
        "<https://en.wikipedia.org/wiki/O'Brien> <svg>hidden</svg>"
      )
    ).toBe("<https://en.wikipedia.org/wiki/O'Brien> hidden")
    expect(normalizeMobileMarkdownPreviewHtml('Replace <your-api-key> now')).toBe(
      'Replace <your-api-key> now'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<span title="</your-api-key>"></span> Replace <your-api-key> now'
      )
    ).toBe('Replace <your-api-key> now')
    expect(
      normalizeMobileMarkdownPreviewHtml('<span title="</string>"></span> Array<string> now')
    ).toBe('Array<string> now')
    expect(
      normalizeMobileMarkdownPreviewHtml('<span title=</string>></span> Array<string> now')
    ).toBe('Array<string> now')
    expect(normalizeMobileMarkdownPreviewHtml('Use <insert name here> next')).toBe(
      'Use <insert name here> next'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<div>Readable text</div>')).toBe('Readable text')
  })

  it('preserves angle brackets inside Markdown code produced from HTML code tags', () => {
    expect(normalizeMobileMarkdownPreviewHtml('<p>Use <code>Array&lt;string&gt;</code></p>')).toBe(
      'Use `Array<string>`'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml('<p>Use <code>&lt;div&gt;x&lt;/div&gt;</code></p>')
    ).toBe('Use `<div>x</div>`')
  })

  it('does not replace literal code placeholder text in markdown prose', () => {
    const literalPlaceholder = '\uE000ORCA_MD_CODE_0\uE000'
    expect(normalizeMobileMarkdownPreviewHtml(`${literalPlaceholder} and \`Array<string>\``)).toBe(
      `${literalPlaceholder} and \`Array<string>\``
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
})

describe('parseMobileMarkdownTree', () => {
  it('shows component and tag names as typed in chat, while a README still drops its tags', () => {
    const blocks = (source: string, chat: boolean): string[] =>
      parseMobileMarkdownTree(source, false, chat).children.map(plainText)
    expect({
      plan: blocks('1. Replace <Modal /> with a <dialog>', true),
      ownMessage: blocks('why does <Header /> render twice inside <Layout>?', true),
      attribute: blocks('Wrap it in <Suspense fallback={null}>…</Suspense><!-- why -->', true),
      block: blocks('Then:\n\n<AppProviders>\n  <Router />\n</AppProviders>\n\nRestart.', true),
      codeInHtml: blocks('<div>Use `<Card />` in <Row /></div>', true),
      readme: blocks('<p align="center">\n  <my-logo /><strong>Orca</strong> runs\n</p>', false)
    }).toEqual({
      plan: ['Replace <Modal /> with a <dialog>'],
      ownMessage: ['why does <Header /> render twice inside <Layout>?'],
      attribute: ['Wrap it in <Suspense fallback={null}>…</Suspense>'],
      block: ['Then:', '<AppProviders>\n  <Router />\n</AppProviders>', 'Restart.'],
      codeInHtml: ['Use <Card /> in <Row />'],
      readme: ['Orca runs']
    })
  })
})
