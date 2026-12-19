// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('rich-markdown inline round-trip boundaries', () => {
  it('keeps literal backticks beside, before, or across links and item paragraphs with inline code', () => {
    const typed = surface('')
    for (const [html, expected, expectedCode] of [
      ['<p>`<code>x</code></p>', '&#96;`x`', 'x'],
      ['<p><code>x</code>`</p>', '`x`&#96;', 'x'],
      ['<p>``<code>x</code>``</p>', '&#96;&#96;`x`&#96;&#96;', 'x'],
      ['<p>a ` b <code>x`y</code></p>', 'a &#96; b ``x`y``', 'x`y'],
      ['<p><em>`</em><em><code>x</code></em></p>', '*&#96;`x`*', 'x'],
      ['<p>a `` b <code>x</code></p>', 'a `` b `x`', 'x'],
      ['<p><a href="u">a \\] ` b</a> <code>x</code></p>', '[a \\] &#96; b](u) `x`', 'x'],
      [
        '<p><a href="u">a ``` b</a> <code>x`</code><!--c--><span><code>`y</code></span></p>',
        '[a &#96;&#96;&#96; b](u) ```x``y```',
        'x``y'
      ],
      ['<p><a href="u">a ` b</a> <code>a`<br>`b</code></p>', '[a &#96; b](u) ``a` `b``', 'a` `b'],
      [
        '<p><span><a href="u">a```b</a><code>`</code></span><code>`</code></p>',
        '[a&#96;&#96;&#96;b](u)``` `` ```',
        '``'
      ],
      ['<p>a ` b <a href="u"><code>x</code></a></p>', 'a &#96; b [`x`](u)', 'x'],
      ['<ul><li><span><p>a `</p></span><p><code>x</code></p></li></ul>', '- a &#96;<br />`x`', 'x'],
      [
        '<ul><li><a href="u">a```b</a><code>`</code><p></p><code>`</code></li></ul>',
        '- [a&#96;&#96;&#96;b](u)``` `` ```',
        '``'
      ],
      [
        '<p><a href="u">`a _b_ <em>c</em> `</a> <code>x</code></p>',
        '[&#96;a &#95;b&#95; *c* &#96;](u) `x`',
        'x'
      ],
      [
        '<p><a href="u">https://x.com/a`b</a> <code>y</code></p>',
        '[https://x.com/a&#96;b](u) `y`',
        'y'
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
      '- use ` or `` for code',
      "[it's ` here](u) and `` there",
      '[press `` twice](u) then run `x`',
      'see https://x.test/a`b ok',
      "[![it's `](i.png) run `ls`](https://x.com)"
    ]) {
      expect(currentMarkdown(surface(src).scope), src).toBe(src)
    }

    typed.editor.innerHTML = '<p><a href="u">a ` [b <em>x</em> c] ` d</a> <code>y</code></p>'
    const exposedBrackets = currentMarkdown(typed.scope)
    expect(exposedBrackets).toBe('[a &#96; &#91;b *x* c&#93; &#96; d](u) `y`')
    expect(surface(exposedBrackets).editor.querySelector('a')?.textContent).toBe('a ` [b x c] ` d')

    typed.editor.innerHTML =
      '<ul><li><p><img src="i.png" alt="it\'s `"> run <code>ls</code></p><p>then <code>cd</code></p></li></ul>'
    const itemSaved = currentMarkdown(typed.scope)
    expect(itemSaved).toBe("- ![it's `](i.png) run `ls`<br />then `cd`")
    expect(
      Array.from(surface(itemSaved).editor.querySelectorAll('code'), (n) => n.textContent)
    ).toEqual(['ls', 'cd'])

    for (const [html, expected] of [
      ['<ul><li><p>a ` b</p><p>c ` d</p><p>e</p></li></ul>', '- a &#96; b<br />c ` d<br />e'],
      [
        '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a ` b<br>c ` d<br>e</td></tr></tbody></table>',
        '| h |\n| --- |\n| a &#96; b<br />c ` d<br />e |'
      ],
      ['<p><a href="a`b">c \\] `</a></p>', '[c \\] &#96;](a`b)'],
      ['<p><a href="u">a ` b</a><code></code></p>', '[a ` b](u)'],
      ['<p>a ` b <a href="u">c ` d</a> e ` f</p>', 'a &#96; b [c &#96; d](u) e ` f'],
      ['<p>a ` b <a href="u">c*d*e</a> f ` g</p>', 'a &#96; b [c&#42;d&#42;e](u) f ` g'],
      [
        '<p>https://x.com/a`b ` <a href="u">c*d*e</a> `</p>',
        'https://x.com/a`b &#96; [c&#42;d&#42;e](u) `'
      ]
    ] as const) {
      typed.editor.innerHTML = html
      const firstSave = currentMarkdown(typed.scope)
      expect(firstSave, html).toBe(expected)
      const reopenedItem = surface(firstSave)
      expect(reopenedItem.editor.querySelector('code'), html).toBeNull()
      expect(currentMarkdown(reopenedItem.scope), html).toBe(firstSave)
    }

    for (const [html, expected] of [
      [
        '<p>https://x.com/a`b `<br>a ` b <code>y</code></p>',
        'https://x.com/a`b &#96;\na &#96; b `y`'
      ],
      ['<p>*https://x.com/a*b`c ` <code>y</code></p>', '*https://x.com/a*b`c ` `y`'],
      ['<p>[a`b](u) <code>y</code></p>', '[a&#96;b](u) `y`']
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const codes = Array.from(surface(saved).editor.querySelectorAll('code'), (n) => n.textContent)
      expect(codes.at(-1), html).toBe('y')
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
    expect(explicitUrl).toBe('*a.*[https://x.com/a&#92;](https://x.com/a\\)~~bar~~')
    expect(surface(explicitUrl).editor.querySelector('a')?.getAttribute('href')).toBe(
      'https://x.com/a\\'
    )
    expect(surface(explicitUrl).editor.querySelector('s')?.textContent).toBe('bar')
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
        '[&#96;&#95;a **x**&#96; c&#42;d&#42;e](u)'
      ],
      ['<p><a href="u">`[<em>x</em>` a*b*c</a></p>', '[&#96;&#91;*x*&#96; a&#42;b&#42;c](u)']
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

  it('parses single-delimiter emphasis across line breaks including closing right after bare URLs', () => {
    for (const [source, expectedHtml, saved] of [
      ['*the\nrelease*', '<p><em>the<br>release</em></p>', '*the\nrelease*'],
      ['_the\nrelease_', '<p><em>the<br>release</em></p>', '*the\nrelease*'],
      ['a*b\nc*d', '<p>a<em>b<br>c</em>d</p>', 'a*b\nc*d'],
      ['_a\nb_c_', '<p>_a<br>b_c_</p>', '_a\nb_c_'],
      ['- *a\n  b*', '<ul><li><p><em>a<br data-wrap-indent="0">b</em></p></li></ul>', '- *a\n  b*']
    ] as const) {
      const { scope, html } = surface(source)
      expect(html, source).toBe(expectedHtml)
      expect(currentMarkdown(scope), source).toBe(saved)
    }

    for (const [source, expectedSaved] of [
      ['*see\nhttps://x.com*', '*see\nhttps://x.com*'],
      ['_see\nhttps://x.com_', '*see\nhttps://x.com*'],
      ['- *see\n  https://x.com*', '- *see\n  https://x.com*'],
      ['> *see\n> https://x.com*', '> *see\n> https://x.com*']
    ] as const) {
      const { scope, editor } = surface(source)
      expect(editor.querySelector('em a')?.getAttribute('href'), source).toBe('https://x.com')
      expect(currentMarkdown(scope), source).toBe(expectedSaved)
    }
  })
})
