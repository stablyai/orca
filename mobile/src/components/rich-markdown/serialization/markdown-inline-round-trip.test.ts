// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('rich-markdown inline round-trip boundaries', () => {
  it('keeps literal asterisks after bare URLs followed by CJK prose', () => {
    const linked = '*见 https://github.com/o/r/issues/12修复&#42;) 说明*'
    expect(currentMarkdown(surface(linked).scope)).toBe(linked)

    const { editor, scope } = surface('http://localhost:3000修复** 说明')
    const paragraph = editor.querySelector('p')!
    const bold = document.createElement('strong')
    bold.append(...Array.from(paragraph.childNodes))
    paragraph.append(bold)
    const saved = currentMarkdown(scope)
    expect(saved).toBe('**http://localhost:3000修复&#42;&#42; 说明**')
    expect(surface(saved).editor.querySelector('strong')?.textContent).toBe(
      'http://localhost:3000修复** 说明'
    )
  })

  it.each([
    ['https://)修复** 说明', 'wrap', '**https://)修复&#42;&#42; 说明**'],
    [
      'https://a.com/x，https://b.com/y',
      'append',
      '[https://a.com/x](https://a.com/x)，[https://b.com/y](https://b.com/y)**粗**'
    ],
    ['https://a.com/x。[a](b)', 'append', '[https://a.com/x](https://a.com/x)。&#91;a](b)**粗**']
  ])('keeps the text of %s when bold is added', (source, edit, saved) => {
    const { editor, scope } = surface(source)
    const paragraph = editor.querySelector('p')!
    const bold = document.createElement('strong')
    bold.append(...(edit === 'wrap' ? Array.from(paragraph.childNodes) : ['粗']))
    paragraph.append(bold)
    const text = paragraph.textContent
    expect(currentMarkdown(scope)).toBe(saved)
    const reopened = surface(saved).editor
    expect(reopened.textContent).toBe(text)
    expect(reopened.querySelector('strong')?.textContent).toBe(bold.textContent)
  })

  it('keeps literal backticks beside, before, or across links and item paragraphs with inline code', () => {
    const typed = surface('')
    for (const [html, expected, expectedCode] of [
      ['<p>``<code>x</code>``</p>', '&#96;&#96;`x`&#96;&#96;', 'x'],
      ['<p>a ` b <code>x`y</code></p>', 'a &#96; b ``x`y``', 'x`y'],
      ['<p><em>`</em><em><code>x</code></em></p>', '*&#96;`x`*', 'x'],
      ['<p><a href="u">a \\] ` b</a> <code>x</code></p>', '[a \\] &#96; b](u) `x`', 'x'],
      [
        '<p><a href="u">a```b</a><code>`</code><span><code>`y</code></span></p>',
        '[a&#96;&#96;&#96;b](u)``` ``y ```',
        '``y'
      ],
      ['<p><a href="u">a ` b</a> <code>a`<br>`b</code></p>', '[a &#96; b](u) ``a` `b``', 'a` `b'],
      [
        '<ul><li><a href="u">a```b</a><code>`</code><p><br data-wrap-indent="2"></p><code>`</code></li></ul>',
        '- [a&#96;&#96;&#96;b](u)``` `` ```',
        '``'
      ],
      ['<p>a ` b <a href="u"><code>x</code></a></p>', 'a &#96; b [`x`](u)', 'x'],
      ['<ul><li><span><p>a `</p></span><p><code>x</code></p></li></ul>', '- a &#96;<br />`x`', 'x'],
      [
        '<p><a href="u">`a _b_ [b <em>x</em> c] `</a> <code>x</code></p>',
        '[&#96;a &#95;b&#95; &#91;b *x* c&#93; &#96;](u) `x`',
        'x'
      ],
      [
        '<p><a href="u">https://x.test/a`b](v) *c* &amp;amp; ` <code>x</code></a></p>',
        '[https://x.test/a&#96;b&#93;(v) &#42;c&#42; &amp;amp; &#96; `x`](u)',
        'x'
      ],
      ['<p><code>a</code> b `<br>c `</p>', '`a` b &#96;\nc `', 'a'],
      ['<p><code>x</code> a ` b <em>c</em> d ` e</p>', '`x` a &#96; b *c* d ` e', 'x'],
      [
        '<p><em>https:</em><em>//x.test/a`</em><em><code>x</code></em></p>',
        '*https://x.test/a`*_`x`_',
        'x'
      ],
      [
        '<p><a href="u">a `` b</a><span>x`</span><span>` y </span><code>z</code></p>',
        '[a &#96;&#96; b](u)x`` y `z`',
        'z'
      ]
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.editor.querySelector('code')?.textContent, html).toBe(expectedCode)
      if (!html.includes('<br>`b')) {
        expect(reopened.editor.textContent, html).toBe(typed.editor.textContent)
      }
      expect(currentMarkdown(reopened.scope), html).toBe(saved)
    }

    // Lone backticks with no matching-length later run save byte-identical.
    for (const src of [
      '- Press ` to open',
      "[it's ` here](u) and `` there",
      '[press `` twice](u) then run `x`',
      'see https://x.test/a`b ok',
      "[![it's `](i.png) run `ls`](https://x.com)"
    ]) {
      expect(currentMarkdown(surface(src).scope), src).toBe(src)
    }

    for (const [html, expected] of [
      ['<ul><li><p>a ` b</p><p>c ` d</p><p>e</p></li></ul>', '- a &#96; b<br />c ` d<br />e'],
      ['<p><em>a`</em><em>`b</em></p>', '*a&#96;*_`b_'],
      ['<ul><li>a `<em><br></em>` b</li></ul>', '- a &#96;<br />` b'],
      [
        '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a ` b<br>c ` d</td></tr></tbody></table>',
        '| h |\n| --- |\n| a &#96; b<br />c ` d |'
      ],
      ['<p><a href="a`b">c \\] `</a></p>', '[c \\] &#96;](a`b)'],
      ['<p><a href="u">a ` b</a><code></code></p>', '[a ` b](u)']
    ] as const) {
      typed.editor.innerHTML = html
      const firstSave = currentMarkdown(typed.scope)
      expect(firstSave, html).toBe(expected)
      expect(surface(firstSave).editor.querySelector('code'), html).toBeNull()
      expect(currentMarkdown(surface(firstSave).scope), html).toBe(firstSave)
    }

    for (const [html, expectedCode] of [
      ['<ul><li><em><p><code>x</code></p></em><em>`</em></li></ul>', 'x'],
      ['<p><em>`</em><em>a*b`</em><code>x</code></p>', 'x'],
      ['<p><em>http:</em><em>//x.com/a`b `</em> <code>c</code></p>', 'c'],
      ['<p>*a <strong>b</strong>*x https://x.com/*`c <code>d</code></p>', 'd'],
      ['<p>[a `] <em>x</em> *b `](u) <em>y</em> http://x.com/*`c <code>d</code></p>', 'd'],
      ['<p>*&lt;br /&gt;x http://a.com/*`y <code>c</code></p>', 'c'],
      ['<p>*a http:<em></em>//x.com/*`b <code>c</code></p>', 'c'],
      ['<p>https://x.com/a`b `<br>a ` b <code>y</code></p>', 'y'],
      ['<p>[a`b](u) <code>y</code></p>', 'y']
    ] as const) {
      typed.editor.innerHTML = html
      const last = [...surface(currentMarkdown(typed.scope)).editor.querySelectorAll('code')].at(-1)
      expect(last?.textContent, html).toBe(expectedCode)
    }

    for (const html of [
      '<p><a href="u">`*` https://x.test/a*b`](v) `</a> <code>x</code></p>',
      '<p><a href="u">a `` b</a><code>x</code><em></em><code>y</code></p>',
      '<p>a ` <a href="https://x.com/foo" data-bare-url="https://x.com/foo" data-bare-url-tail="*">https://x.com/foo</a>*<em>b</em> ` c</p>',
      '<ul><li><a href="u">a ` b</a><br><span>x`</span><em><p>   </p></em><span>` y</span></li></ul>'
    ]) {
      typed.editor.innerHTML = html
      const reopened = surface(currentMarkdown(typed.scope)).editor
      expect(reopened.querySelector('a')?.getAttribute('href'), html).toBeTruthy()
      expect(reopened.querySelector(html.includes('<em>b</em>') ? 'code' : 'em'), html).toBeNull()
    }
  })

  it('parses escaped closing brackets in links and images and protects trailing odd backslashes', () => {
    const markdown =
      '[a \\] b](https://x.com)\n\n![f \\] g](https://x.com/b.png)\n\n[![c \\] d](https://x.com/c.png) e](https://y.com)'
    const { scope, editor } = surface(markdown)
    expect(
      Array.from(editor.querySelectorAll('a:not([data-bare-url])'), (l) => [
        l.getAttribute('href'),
        l.textContent
      ])
    ).toEqual([
      ['https://x.com', 'a \\] b'],
      ['https://y.com', ' e']
    ])
    expect(Array.from(editor.querySelectorAll('img'), (img) => img.getAttribute('alt'))).toEqual([
      'f \\] g',
      'c \\] d'
    ])
    expect(currentMarkdown(scope)).toBe(markdown)
    expect(
      surface('[a \\\\] b](https://x.com)').editor.querySelector('a:not([data-bare-url])')
    ).toBeNull()
    expect(surface('![a \\\\] b](https://x.com/b.png)').editor.querySelector('img')).toBeNull()

    const trailing = surface('')
    trailing.editor.innerHTML =
      '<p><a href="https://x.com">foo\\</a> <img src="https://x.com/b.png" alt="bar\\"></p>'
    const saved = currentMarkdown(trailing.scope)
    expect(saved).toBe('[foo&#92;](https://x.com) ![bar&#92;](https://x.com/b.png)')
    expect(surface(saved).editor.querySelector('a')?.textContent).toBe('foo\\')
    expect(surface(saved).editor.querySelector('img')?.getAttribute('alt')).toBe('bar\\')

    trailing.editor.innerHTML =
      '<p><em>a.</em><a href="https://x.com/a\\" data-bare-url="https://x.com/a\\">https://x.com/a\\</a><s>bar</s></p>'
    const explicitUrl = currentMarkdown(trailing.scope)
    expect(explicitUrl).toBe('*a.*[https://x.com/a&#92;](https://x.com/a\\ "")~~bar~~')
    const reopened = surface(explicitUrl)
    expect(reopened.editor.querySelector('a')?.getAttribute('href')).toBe('https://x.com/a\\')
    expect(reopened.editor.querySelector('s')?.textContent).toBe('bar')
    expect(currentMarkdown(reopened.scope)).toBe(explicitUrl)
  })

  // CommonMark 6.6: a raw HTML tag or comment is written as is, so `_` inside it is never a mark.
  it.each([
    'Chart: <img src="src/__tests__/__snapshots__/chart.png" alt="chart">',
    'Draft <!-- __draft__: rewrite _this_ --> done',
    '- Todo <!-- first<br />second __x__ --> done'
  ])('saves the raw HTML in %j as written', (markdown) => {
    expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
  })

  it('escapes link-label emphasis punctuation only when it would parse as marks', () => {
    const typed = surface('')
    for (const [html, expected] of [
      ['<p><a href="x">a*b*c</a></p>', '[a&#42;b&#42;c](x)'],
      ['<p><a href="x">_a_ __b__</a></p>', '[&#95;a&#95; &#95;&#95;b&#95;&#95;](x)'],
      ['<p><a href="x">~~a~~ ~b~</a></p>', '[&#126;&#126;a&#126;&#126; ~b~](x)'],
      ['<p><a href="x">[d] a*b*c</a></p>', '[&#91;d&#93; a&#42;b&#42;c](x)'],
      ['<p><a href="x"><strong>b</strong> a*c*d</a></p>', '[**b** a&#42;c&#42;d](x)'],
      ['<p><a href="x"><em>_a_</em></a></p>', '[*&#95;a&#95;*](x)'],
      [
        '<p><a href="u">`_a <strong>x</strong>` c*d*e</a></p>',
        '[&#96;&#95;a **x**` c&#42;d&#42;e](u)'
      ],
      ['<p><a href="u">`[<em>x</em>` a*b*c</a></p>', '[&#96;&#91;*x*&#96; a&#42;b&#42;c](u)'],
      ['<p><a href="u">a ` b*c*d</a></p>', '[a ` b&#42;c&#42;d](u)']
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      expect(surface(saved).html, html).toBe(html)
      expect(currentMarkdown(surface(saved).scope), html).toBe(saved)
    }

    for (const src of [
      '[foo_bar](u)',
      '[2 * 3](u)',
      '[**bold** foo_bar](u)',
      '[_a*b_](u)',
      '[`code*under` text_here](u)',
      'https://x.test/a*b'
    ]) {
      expect(currentMarkdown(surface(src).scope), src).toBe(src)
    }
  })
})
