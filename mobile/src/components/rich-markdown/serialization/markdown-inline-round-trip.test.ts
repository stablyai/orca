// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('rich-markdown inline round-trip boundaries', () => {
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
      ['<p><a href="x"><em>_a_</em></a></p>', '[*&#95;a&#95;*](x)']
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
