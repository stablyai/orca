// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('rich-markdown block round-trip boundaries', () => {
  it('keeps paragraph lines starting with fences or block markers as paragraph text on reopen', () => {
    const typed = surface('')
    for (const [html, expected] of [
      [
        '<p>``` a</p>\n<ul><li><p>``` b</p></li></ul>\n<p>after</p>',
        '&#96;&#96;&#96; a\n\n- &#96;&#96;&#96; b\n\nafter'
      ],
      ['<p>foo<br>   ```js<br>```b</p>', 'foo\n   &#96;&#96;&#96;js\n&#96;&#96;&#96;b'],
      [
        '<blockquote><p>``` a<br>- ```js<br>&gt;\t```js<br>1234567890. ```js</p></blockquote>',
        '> &#96;&#96;&#96; a\n> - &#96;&#96;&#96;js\n> >\t&#96;&#96;&#96;js\n> 1234567890. &#96;&#96;&#96;js'
      ],
      ['<p>~~~~~<br><s>~~~a</s></p>', '~~&#126;&#126;&#126;\n~~&#126;&#126;&#126;a~~'],
      [
        '<p># Title<br>- item<br>1. item<br>&gt; quote<br>---<br>**a<br>***<br>__b<br>___</p>',
        '&#35; Title\n&#45; item\n&#49;. item\n&#62; quote\n&#45;--\n**a\n&#42;&#42;&#42;\n__b\n&#95;&#95;&#95;'
      ],
      ['<p># a | b<br>--- | ---</p>', '&#35; a | b\n&#45;-- | ---'],
      [
        '<p><img data-workspace-path="i.png" alt="it\'s `"><br>~~~ run <code>ls</code></p>',
        "![it's `](i.png)\n~~&#126; run `ls`"
      ],
      ['<p>a `b<br># c<br>```js` d</p>', 'a &#96;b\n&#35; c\n&#96;&#96;&#96;js&#96; d'],
      ['<p>a `<br># h<br>``b`c``</p>', 'a &#96;\n&#35; h\n&#96;&#96;b&#96;c&#96;&#96;'],
      [
        '<p><em>see <a href="https://x.com/a`b" data-bare-url="https://x.com/a`b">https://x.com/a`b</a></em>`c<br># d`</p>',
        '*see https://x.com/a`b*&#96;c\n&#35; d`'
      ],
      [
        '<p><strong>a <a href="https://x.com/a*b![x" data-bare-url="https://x.com/a*b![x">https://x.com/a*b![x</a></strong>`c<br># h<br>`](u)</p>',
        '**a https://x.com/a*b![x**&#96;c\n&#35; h\n`](u)'
      ],
      ['<p><a href="u">a `b ] c<br># d` e</a></p>', '[a &#96;b &#93; c\n&#35; d&#96; e](u)']
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.html, html).toBe(html)
      expect(currentMarkdown(reopened.scope), html).toBe(saved)
    }

    // Encoding outer backticks inside a single-text-node link label must also protect inner backticks.
    for (const [html, expected] of [
      [
        '<p><a href="https://example.com/`e">a ``b `c\n# h\n`` d</a></p>',
        '[a &#96;&#96;b &#96;c\n&#35; h\n&#96;&#96; d](https://example.com/&#96;e)'
      ],
      [
        '<ul><li><p>a</p><p><em>!https://x.com/a</em>*`c<br data-wrap-indent="0">```js<br data-wrap-indent="0">`</p></li></ul>',
        '- a<br />*!https://x.com/a**&#96;c\n  &#96;&#96;&#96;js\n  `'
      ]
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.editor.querySelector('code'), html).toBeNull()
      expect(reopened.editor.querySelector('a')?.getAttribute('href'), html).toContain('https://')
      const resaved = currentMarkdown(reopened.scope)
      expect(surface(resaved).html, html).toBe(reopened.html)
      expect(currentMarkdown(surface(resaved).scope), html).toBe(resaved)
    }

    // Blank lines inside a paragraph split into separate paragraphs on reopen, so each segment protects its own spans.
    for (const [html, expected, reopenedHtml] of [
      [
        '<p>a `<br><br>b `<br># h<br>```js<br>c `</p>',
        'a `\n\nb &#96;\n&#35; h\n&#96;&#96;&#96;js\nc &#96;',
        '<p>a `</p>\n<p>b `<br># h<br>```js<br>c `</p>'
      ],
      [
        '<blockquote><p>A ````<br><br>u `` y ````v `` ``` t````<br>```b<br>s `<br><br>p `w `` q`</p></blockquote>',
        '> A ````\n>\n> u `` y &#96;&#96;&#96;&#96;v &#96;&#96; ``` t&#96;&#96;&#96;&#96;\n> &#96;&#96;&#96;b\n> s `\n>\n> p &#96;w &#96;&#96; q&#96;',
        '<blockquote><p>A ````<br><br>u `` y ````v `` ``` t````<br>```b<br>s `<br><br>p `w `` q`</p></blockquote>'
      ],
      [
        '<blockquote><p><code>&amp;#96;</code><br><br>```js</p></blockquote>',
        '> `&#96;`\n>\n> &#96;&#96;&#96;js',
        '<blockquote><p><code>&amp;#96;</code></p>\n<p>```js</p></blockquote>'
      ],
      [
        '<blockquote><p>a `</p><p>```js</p><p><code>x</code></p></blockquote>',
        '> a `\n>\n> &#96;&#96;&#96;js\n>\n> `x`',
        '<blockquote><p>a `</p>\n<p>```js</p>\n<p><code>x</code></p></blockquote>'
      ],
      [
        '<blockquote><ul><li><p>a `</p></li><li><p>```js</p></li><li><p>b `</p></li></ul><p>* x</p></blockquote>',
        '> - a &#96;\n> - &#96;&#96;&#96;js\n> - b &#96;\n>\n> * x',
        '<blockquote><p>- a `<br>- ```js<br>- b `<br><br>* x</p></blockquote>'
      ],
      [
        '<blockquote><div>a `<pre><code>y</code></pre>b `<br><br><br>```js</div><p>* z</p><p>c `</p></blockquote>',
        '> a `\n>\n> ```\n> y\n> ```\n>\n> b &#96;\n>\n>\n> &#96;&#96;&#96;js\n>\n> * z\n>\n> c &#96;',
        '<blockquote><p>a `</p>\n<pre data-language=""><code>y</code></pre>\n<p>b `<br><br><br>```js<br><br>* z<br><br>c `</p></blockquote>'
      ]
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.html, html).toBe(reopenedHtml)
      expect(currentMarkdown(reopened.scope), html).toBe(saved)
    }

    // Multi-stage backtick-fence cascades stay paragraphs without corrupting genuine 3+-backtick inline code spans.
    typed.editor.innerHTML =
      '<p><a href="foo/a```b">x</a><br><code>a``b</code><br>x `````<br>`````4 b3 `````<br>`````3 b2 ````<br>````2 b1 ```<br>```1 b0 `<br>```0<br>a0 `<br>a1 ```<br>a2 ````<br>a3 `````</p><p>next paragraph</p>'
    const cascadeReopened = surface(currentMarkdown(typed.scope))
    expect(cascadeReopened.editor.querySelector('pre')).toBeNull()
    expect(cascadeReopened.editor.querySelector('code')?.textContent).toBe('a``b')
    expect(cascadeReopened.editor.lastElementChild?.textContent).toBe('next paragraph')

    // List code blocks inside a mixed blockquote div stay <pre> when a sibling paragraph escapes a fence.
    typed.editor.innerHTML =
      '<blockquote><div><pre><code>y</code></pre><p>a `</p><ul><li><p>item</p><pre><code>z</code></pre></li></ul><p>~~~js</p></div><p>b `</p></blockquote>'
    expect(surface(currentMarkdown(typed.scope)).editor.querySelectorAll('pre').length).toBe(2)

    // Links exposed on the final protection pass still encode unmatched inner backticks so outer text cannot steal them.
    typed.editor.innerHTML =
      '<p>x `````a<br>x ````b<br>x ```c<br>[x ``````y `z<br># h<br>`````` w](https://example.com) `e<br>x ```d<br>x ````f<br>x `````g</p>'
    const deepLinkReopened = surface(currentMarkdown(typed.scope))
    expect(deepLinkReopened.editor.querySelector('a')?.getAttribute('href')).toBe(
      'https://example.com'
    )
    expect(deepLinkReopened.editor.querySelector('code')).toBeNull()

    // Bare CR splits lines in the reader too; inline code with triple backticks or U+2028 stays intact.
    for (const [html, expected, codeText] of [
      ['<p>a&#13;```js</p>', 'a\r&#96;&#96;&#96;js', undefined],
      ['<p><code>a&#13;```b</code></p>', '````a ```b````', 'a ```b'],
      ['<p><code>a\u2028```b</code></p>', '````a\u2028```b````', 'a\u2028```b']
    ] as const) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.editor.querySelector('pre'), html).toBeNull()
      expect(reopened.editor.querySelector('code')?.textContent, html).toBe(codeText)
    }

    // Task checkboxes never open a backtick fence, and structured blockquote notes stay byte-identical on reopen.
    for (const md of [
      '> - [ ] ```js',
      '> - ![`](i.png) `&#96;`\n>\n> a `',
      '> a `\n>\n> - b &#96; `x`',
      '> a `\n>\n> ~~&#126;x\n>\n> b `',
      '# Title\u2028more',
      '1. step\u2028detail'
    ]) {
      expect(currentMarkdown(surface(md).scope), md).toBe(md)
    }
    expect(
      surface('> a `\n>\n> - b &#96; `x`').editor.querySelector('blockquote ul li code')
        ?.textContent
    ).toBe('x')
    expect(
      surface('> - [ ] ```js').editor.querySelector('blockquote input[type="checkbox"]')
    ).not.toBeNull()
    expect(surface('-\u00a0item').editor.querySelector('ul li')?.textContent).toBe('item')
    expect(surface('#\u00a0Title').editor.querySelector('h1')?.textContent).toBe('Title')
  })
})
