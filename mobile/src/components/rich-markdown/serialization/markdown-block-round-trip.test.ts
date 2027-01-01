// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('rich-markdown block round-trip boundaries', () => {
  // The table once took in the comment's `-->` and the note's own text below it, saving `| Shown |  |`.
  it('ends a commented-out table at the line that closes the comment', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | --> |'
    expect(currentMarkdown(surface(`<!--\n\n${table.replace('-->', '2')}\n-->\nShown`).scope)).toBe(
      `<!--\n\n${table.replace('-->', '2')}\n\n-->\nShown`
    )
    expect(currentMarkdown(surface(table).scope)).toBe(table)
  })

  // A typed `Order #` was saved as `## Order #`, which every Markdown reader shows as `Order`.
  it('leaves closing hashes out of a heading title and keeps a title that ends in one', () => {
    for (const [source, title] of [
      ['## Setup ##', 'Setup'],
      ['## Order &#35;', 'Order #'],
      ['## C#', 'C#']
    ]) {
      const { scope, editor } = surface(source!)
      expect(editor.querySelector('h2')?.textContent).toBe(title)
      expect(currentMarkdown(scope)).toBe(source)
    }
  })

  it('opens a numbered checklist right under text with checkboxes while keeping plain numbered lines in the paragraph', () => {
    const checklist = surface('Next steps\n2. [ ] Package\n3. [x] Ship')
    const inputs = Array.from(
      checklist.editor.querySelectorAll<HTMLInputElement>(
        'ul[data-type="taskList"] input[type="checkbox"]'
      )
    )
    expect(checklist.editor.firstElementChild?.outerHTML).toBe('<p>Next steps</p>')
    expect(inputs.map((input) => input.checked)).toEqual([false, true])
    expect(
      Array.from(checklist.editor.querySelectorAll('li'), (li) =>
        li.getAttribute('data-list-number')
      )
    ).toEqual(['2', '3'])

    inputs[0]!.checked = true
    const saved = currentMarkdown(checklist.scope)
    expect(saved).toBe('Next steps\n\n2. [x] Package\n3. [x] Ship')
    const reopened = surface(saved)
    expect(
      Array.from(
        reopened.editor.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
        (input) => input.checked
      )
    ).toEqual([true, true])
    expect(currentMarkdown(reopened.scope)).toBe(saved)

    // Delimiter variants and bare numbered checkboxes also open as task items.
    for (const variant of ['Next steps\n2) [X] Done', 'Next steps\n2. [ ]']) {
      const opened = surface(variant)
      expect(opened.editor.querySelectorAll('input[type="checkbox"]'), variant).toHaveLength(1)
      expect(opened.editor.querySelector('li')?.getAttribute('data-list-number'), variant).toBe('2')
    }

    // Non-checkbox numbered lines past 1 still stay inside the paragraph per CommonMark.
    const prose = surface('Next steps\n2. Package\n3. Ship')
    expect(prose.editor.querySelector('ol, ul')).toBeNull()
    expect(prose.html).toBe('<p>Next steps<br>2. Package<br>3. Ship</p>')
    expect(currentMarkdown(prose.scope)).toBe('Next steps\n2. Package\n3. Ship')

    // A literal numbered checklist typed inside a paragraph escapes on save so it stays text on reopen.
    const literal = surface('')
    literal.editor.innerHTML = '<p>Next steps<br>2. [ ] Package</p>'
    const escaped = currentMarkdown(literal.scope)
    expect(escaped).toBe('Next steps\n&#50;. [ ] Package')
    expect(surface(escaped).html).toBe('<p>Next steps<br>2. [ ] Package</p>')
  })

  it('keeps paragraph lines starting with fences or block markers as paragraph text on reopen', () => {
    const typed = surface('')
    const blockStarts =
      '<p>``` a<br>   ```js<br>```b</p>\n<ul><li><p>``` b</p></li></ul>\n<p># Title<br>- item<br>1. item<br>&gt; quote<br>---<br>**a<br>***<br>__b<br>___<br>~~~~~<br><s>~~~a</s><br># a | b<br>--- | ---</p>\n<p><img data-workspace-path="i.png" alt="it\'s `"><br>~~~ run <code>ls</code></p>\n<p>a `b<br># c<br>```js` d</p>\n<p>a `<br># h<br>``b`c``</p>\n<blockquote><p>``` a<br>- ```js<br>&gt;\t```js<br>1234567890. ```js<br>- a<br>    ```js<br>&gt;     foo<br>&gt;     - x<br># Title<br>    ```js<br>---<br>    ~~~js<br>&gt;<br>    foo<br>a | b<br>--- | ---<br>c | d<br>    ```js<br># H<br>    - x<br># U<br>\u3000<br>    foo</p></blockquote>\n<blockquote><p>a `<br><br> b `<br><br> ```js<br>c `</p></blockquote>\n<blockquote><p>x ``<br><br><br>b `<br>y ``<br>```js<br># h<br>c `</p></blockquote>\n<ul><li><p>one<br data-wrap-indent="0">\u3000# note<br data-wrap-indent="0">    ```js<br data-wrap-indent="0">&lt;div&gt;hi&lt;/div&gt;<br data-wrap-indent="0">***\u3000<br data-wrap-indent="0">&lt;div\u3000<br data-wrap-indent="0">after</p></li><li data-item-blocks=""><p>one</p><p># note</p></li></ul>\n<p><em>see <a href="https://x.com/a`b" data-bare-url="https://x.com/a`b">https://x.com/a`b</a></em>`c<br># d`<br><strong>a <a href="https://x.com/a*b![x" data-bare-url="https://x.com/a*b![x">https://x.com/a*b![x</a></strong>`e<br># h<br>`](u)<br><a href="u">a `b ] c<br># d` e</a></p>'
    const spelled = (code: number, char: string) =>
      `<span data-spelled-angle="&amp;#${code};">${char}</span>`
    const cases: readonly (readonly [string, string, string?])[] = [
      [
        // An indent with no item open: a shorter indent ended it, or its number cannot interrupt the text above
        '<blockquote><p>- a<br><br> b<br><br>    c<br><br>    d</p></blockquote>\n<blockquote><p>a<br>2. b<br><br>    c</p></blockquote>',
        '> - a\n>\n>  b\n>\n> &#32;   c\n>\n> &#32;   d\n\n> a\n> 2. b\n>\n> &#32;   c'
      ],
      [
        // An empty item ends at a blank line, and no item opens inside an HTML block
        '<blockquote><p>1.  <br><br>    Then restart.<br>2.  b</p></blockquote>\n<blockquote><p>&lt;div&gt;<br>10. a<br><br>    b</p></blockquote>',
        '> 1.  \n>\n> &#32;   Then restart.\n> 2.  b\n\n> <div>\n> 10. a\n>\n> &#32;   b'
      ],
      [
        // Text the editor does not reopen as an item: below an empty task, a comment, or an indented line of a paragraph
        '<blockquote><p>- [ ] <br>b<br><br>    c</p></blockquote>\n<blockquote><p>&lt;!-- c --&gt;<br>10. a<br><br>    b</p></blockquote>\n<blockquote><p>a<br>    - b<br>10. c<br><br>    d</p></blockquote>',
        '> - [ ] \n> b\n>\n> &#32;   c\n\n> <!-- c -->\n> 10. a\n>\n> &#32;   b\n\n> a\n>     - b\n> 10. c\n>\n> &#32;   d'
      ],
      [
        // A marker typed below a list or text stays a marker at its level, however often the note is saved
        '<blockquote><ul><li><p>a</p></li></ul><p>   - b</p></blockquote>\n<blockquote><p>c</p><p> - d</p></blockquote>',
        '> - a\n>\n> - b\n\n> c\n>\n> - d',
        '<blockquote><ul><li><p>a</p></li></ul>\n<ul><li><p>b</p></li></ul></blockquote>\n<blockquote><p>c</p>\n<ul><li><p>d</p></li></ul></blockquote>'
      ],
      [
        blockStarts,
        "&#96;&#96;&#96; a\n   &#96;&#96;&#96;js\n&#96;&#96;&#96;b\n\n- &#96;&#96;&#96; b\n\n&#35; Title\n&#45; item\n&#49;. item\n&#62; quote\n&#45;--\n**a\n&#42;&#42;&#42;\n__b\n&#95;&#95;&#95;\n~~&#126;&#126;&#126;\n~~&#126;&#126;&#126;a~~\n&#35; a | b\n&#45;-- | ---\n\n![it's `](i.png)\n~~&#126; run `ls`\n\na &#96;b\n&#35; c\n&#96;&#96;&#96;js&#96; d\n\na &#96;\n&#35; h\n&#96;&#96;b&#96;c&#96;&#96;\n\n> &#96;&#96;&#96; a\n> - &#96;&#96;&#96;js\n> >\t&#96;&#96;&#96;js\n> 1234567890. &#96;&#96;&#96;js\n> - a\n>     &#96;&#96;&#96;js\n> > &#32;   foo\n> > &#32;   - x\n> # Title\n> &#32;   &#96;&#96;&#96;js\n> ---\n> &#32;   ~~~js\n> >\n> &#32;   foo\n> a | b\n> --- | ---\n> c | d\n> &#32;   &#96;&#96;&#96;js\n> # H\n> &#32;   - x\n> # U\n> \u3000\n> &#32;   foo\n\n> a &#96;\n>\n> &#32;b &#96;\n>\n> &#32;&#96;&#96;&#96;js\n> c &#96;\n\n> x &#96;&#96;\n>\n>\n> b &#96;\n> y &#96;&#96;\n> &#96;&#96;&#96;js\n> # h\n> c &#96;\n\n- one\n  \u3000&#35; note\n      &#96;&#96;&#96;js\n  <div>hi</div>\n  &#42;&#42;&#42;\u3000\n  <div\u3000\n  after\n- one\n\n  &#35; note\n\n*see https://x.com/a`b*&#96;c\n&#35; d&#96;\n**a https://x.com/a*b![x**&#96;e\n&#35; h\n&#96;](u)\n[a &#96;b &#93; c\n&#35; d&#96; e](u)",
        // A `<` or `>` the save spelled as a reference reopens with that spelling kept.
        blockStarts.replace('<br>&gt; quote', `<br>${spelled(62, '&gt;')} quote`)
      ],
      [
        '<p><a href="https://example.com/`e">a ``b `c\n# h\n`` d</a></p>\n<p>a `<br><br>b `<br># h<br>```js<br>c `</p>\n<p>a&#13;```js</p>\n<p><code>a&#13;```b</code></p>\n<p><code>a\u2028```b</code></p>\n<ul><li><p>a</p><p><em>!https://x.com/a</em>*`c<br data-wrap-indent="0">```js<br data-wrap-indent="0">`</p></li><li data-item-blocks=""><p>one<br data-wrap-indent="0">&lt;div&gt;hi&lt;/div&gt;<br data-wrap-indent="0">-<br data-wrap-indent="0">after</p></li><li data-item-blocks=""><p>two</p><div><br></div></li><li data-item-blocks=""><div><br></div><p>three</p></li><li data-item-blocks=""><p>four</p><br></li></ul>\n<blockquote><p><code>&amp;#96;</code><br><br>```js</p><p>a `</p><p><code>x</code></p></blockquote>\n<blockquote><div><pre><code>y</code></pre>b `<br><br><br>```js</div><p>* z</p><p>c `</p></blockquote>',
        '[a &#96;&#96;b &#96;c\n&#35; h\n&#96;&#96; d](https://example.com/&#96;e)\n\na `\n\nb &#96;\n&#35; h\n&#96;&#96;&#96;js\nc &#96;\n\na\r&#96;&#96;&#96;js\n\n````a ```b````\n\n````a\u2028```b````\n\n- a<br />*!https://x.com/a**&#96;c\n  &#96;&#96;&#96;js\n  `\n- one\n  <div>hi</div>\n  &#45;\n  after\n- two\n- three\n- four\n\n> `&#96;`\n>\n> &#96;&#96;&#96;js\n>\n> a `\n>\n> `x`\n\n> ```\n> y\n> ```\n>\n> b &#96;\n>\n>\n> &#96;&#96;&#96;js\n>\n> * z\n>\n> c `',
        '<p><a href="https://example.com/`e">a ``b `c<br># h<br>`` d</a></p>\n<p>a `</p>\n<p>b `<br># h<br>```js<br>c `</p>\n<p>a<br>```js</p>\n<p><code>a ```b</code></p>\n<p><code>a\u2028```b</code></p>\n<ul><li><p>a<br data-source-break=""><em>!<a href="https://x.com/a" data-bare-url="https://x.com/a">https://x.com/a</a></em>*`c<br data-wrap-indent="0">```js<br data-wrap-indent="0">`</p></li><li><p>one<br data-wrap-indent="0">&lt;div&gt;hi&lt;/div&gt;<br data-wrap-indent="0">-<br data-wrap-indent="0">after</p></li><li><p>two</p></li><li><p>three</p></li><li><p>four</p></li></ul>\n<blockquote><p><code>&amp;#96;</code></p>\n<p>```js</p>\n<p>a `</p>\n<p><code>x</code></p></blockquote>\n<blockquote><pre data-language=""><code>y</code></pre>\n<p>b `<br><br><br>```js<br><br>* z<br><br>c `</p></blockquote>'
      ],
      [
        // A tag typed over a lazy line, which saves left of the item's text
        '<ul><li><p>one<br data-wrap-indent="-2">&lt;div&gt;hi&lt;/div&gt;</p></li><li><p>b</p></li></ul>',
        '- one\n&#60;div>hi</div>\n- b',
        `<ul><li><p>one<br data-wrap-indent="-2">${spelled(60, '&lt;')}div&gt;hi&lt;/div&gt;</p></li><li><p>b</p></li></ul>`
      ]
    ]
    for (const [html, expected, reopenedHtml = html] of cases) {
      typed.editor.innerHTML = html
      const saved = currentMarkdown(typed.scope)
      expect(saved, html).toBe(expected)
      const reopened = surface(saved)
      expect(reopened.html, html).toBe(reopenedHtml)
      const resaved = currentMarkdown(reopened.scope)
      expect(surface(resaved).html, html).toBe(reopenedHtml)
      expect(currentMarkdown(surface(resaved).scope), html).toBe(resaved)
    }

    // Multi-stage cascades, deep links, fence-parity code preservation, blockquote sub-block parity, and CR/U+2028/NBSP.
    const reopen = (html: string) => {
      typed.editor.innerHTML = html
      return surface(currentMarkdown(typed.scope)).editor
    }
    const [cascade, deep, parity, q1, q2, q3, q4, q5, q6, q7, crlf] = [
      '<p><a href="foo/a```b">x</a><br><code>a``b</code><br>x `````<br>`````4 b3 `````<br>`````3 b2 ````<br>````2 b1 ```<br>```1 b0 `<br>```0<br>a0 `<br>a1 ```<br>a2 ````<br>a3 `````</p><p>next</p>',
      '<p>x `````a<br>x ````b<br>x ```c<br>[x ``````y `z<br># h<br>`````` w](https://example.com) `e<br>x ```d<br>x ````f<br>x `````g</p>',
      '<p>a ```b\n```js\n````\nc``` d ```\n# h\n<code>y</code> ```</p>',
      '<blockquote><p>a `</p><p>* x</p><p><code>&amp;#96;&amp;#96;&amp;#96;</code></p><p>```js</p></blockquote>',
      '<blockquote><p>a `</p><p>* x</p><p><code>&amp;#96;&amp;#96;&amp;#96;js </code><br>```js</p><p>`</p></blockquote>',
      '<blockquote><div><pre><code>y</code></pre><p>a `</p><ul><li><p>item</p><pre><code>z</code></pre></li></ul><p>~~~js</p></div><p>b `</p></blockquote>',
      '<blockquote><p>a `</p><p>p1<br><br>p2</p><blockquote><p>*<em>a</em>*</p></blockquote><h1><em>*</em></h1><p>b `</p></blockquote>',
      '<blockquote><p><a href="u">a `b ] ![x [y](z)<br>d` e</a><br>~~~js</p></blockquote>',
      '<blockquote><p>~~~js<br><a href="foo/`x">p<br>q</a> c `<br># H</p><p>d `</p></blockquote>',
      '<blockquote><p>![a</p><p>* x</p><p><code>](u) </code>`<code>&amp;#96;</code></p></blockquote>',
      '<p>a&#13;&#10;&#13;&#10; &#13;&#10;code</p>'
    ].map(reopen)
    expect(
      [
        cascade!.querySelector('pre'),
        cascade!.querySelector('code')?.textContent,
        cascade!.lastElementChild?.textContent,
        deep!.querySelector('a')?.getAttribute('href'),
        deep!.querySelector('code'),
        parity!.querySelector('code')?.textContent,
        q1!.querySelector('code')?.textContent,
        q2!.querySelectorAll('code').length,
        q3!.querySelectorAll('pre').length,
        q4!.querySelector('blockquote blockquote p em')?.textContent,
        q4!.querySelector('blockquote h1 em')?.textContent,
        q5!.querySelector('a')?.getAttribute('href'),
        q5!.querySelector('img'),
        q6!.querySelector('a')?.getAttribute('href'),
        q6!.querySelector('code'),
        q7!.querySelector('img'),
        crlf!.innerHTML
      ].join('|')
    ).toBe(
      '|a``b|next|https://example.com||y|&#96;&#96;&#96;|1|2|a|*|u||foo/`x|||<p>a</p>\n<p>code</p>'
    )
    for (const html of [
      '<blockquote><ul><li><p>a `<br data-wrap-indent="-2">\u3000- x</p></li><li><p>```js</p></li><li><p>b `</p></li></ul><p>* x</p></blockquote>',
      '<blockquote><p>a `</p><p>_x_</p><h1>foo<br>bar</h1><table><tr><th>h1</th><th>h2</th></tr><tr><td>c1</td></tr></table><blockquote><p>p1<br><br>_x_</p></blockquote><p>```js</p><p>b `</p></blockquote>',
      '<blockquote><p>a `<br># H<br>a `<br>```js<br>a `</p></blockquote>',
      '<blockquote><p>a `<br>&gt; b `<br>&gt;     foo<br>&gt; c `</p></blockquote>',
      '<blockquote><p>&gt; h1 ` | h2<br>&gt; --- | ---<br>&gt; a `<br>&gt;     foo<br>&gt; b `</p></blockquote>',
      '<blockquote><p>- a `<br>&lt;div&gt;hi&lt;/div&gt;<br>b `<br>```js<br>c `</p></blockquote>',
      '<blockquote><p>- a `<br>-<br>b `<br>```js<br>c `</p></blockquote>',
      '<blockquote><p>p `<br>w ``<br># H1<br>z ``<br>b `<br>d ``<br>~~~2<br>c `<br># H2<br>~~~1<br>x ``</p></blockquote>',
      '<blockquote><p>&gt; a `<br>b `<br>1.<br>```js<br>c `</p></blockquote>',
      '<blockquote><p>x `<br>- [ ]<br>a `<br>1.<br>```js<br>b `</p></blockquote>',
      '<blockquote><p>-\u3000a `<br>b `<br>```js<br>c `</p></blockquote>',
      '<blockquote><p>x `<br>&gt; - a<br>&gt;<br>&gt; b `<br>&gt; 1.<br>&gt; ```js<br>&gt; c `</p></blockquote>',
      '<blockquote><p>x `<br>&gt; - a<br>&gt;<br>&gt;   b `<br>&gt;   1.<br>&gt;   ```js<br>&gt;   c `</p></blockquote>',
      '<blockquote><p>a `<br>&gt; b ` | c<br>&gt;     --- | ---<br>&gt; d `</p></blockquote>',
      '<blockquote><p>x0 ``<br>~~~<br>p1 `<br># H1<br>u1 ` d0 `` x1 ```` v1 `<br># H1b<br>p2 ```<br># H2<br>u2 ``` d1 ```` x2 `````` v2 ```<br># H2b<br>p3 `````<br># H3<br>u3 ````` d2 `````` x3 ```````` v3 `````<br># H3b<br>p4 ```````<br># H4<br>u4 ``````` d3 ```````` v4 ```````</p></blockquote>',
      '<blockquote><p>x0 ``<br>~~~<br>p1 `<br><br>u1 ` d0 `` x1 ```` v1 `<br><br>p2 ```<br><br>u2 ``` d1 ```` x2 `````` v2 ```<br><br>p3 `````<br><br>u3 ````` d2 `````` x3 ```````` v3 `````<br><br>p4 ```````<br><br>u4 ``````` d3 ```````` v4 ```````</p></blockquote>',
      '<blockquote><p>x `````<br><br>`````4 b3 `````<br><br>`````3 b2 ````<br><br>````2 b1 ```<br><br>```1 b0 `<br><br>```0<br><br>a0 `<br><br>a1 ```<br><br>a2 ````<br><br>a3 `````</p></blockquote>'
    ]) {
      const ed = reopen(html)
      expect([ed.querySelector('pre'), ed.textContent?.includes('&#')], html).toEqual([null, false])
    }
    for (const md of [
      '> - [ ] ```js\n>\n> - ![`](i.png) `&#96;`\n>\n> a `\n>\n> - b &#96; `x`\n>\n> ~~&#126;x\n>\n> b `\n>\n> - a | b\n>   --- | ---\n> - first\n>\n>   second\n>   -\n\n- before\n  # \n  #\u2028detail\n  after\n\n# Title\u2028more\n\n1. step\u2028detail',
      '> `&#96;` [a `b\n> # H &#124;\n> c` d](u)\n> &#126;',
      '-\u00a0item\n\n#\u00a0Title'
    ]) {
      const reopened = surface(md)
      if (md.includes('&#124;')) {
        expect([
          reopened.editor.querySelector('h1'),
          reopened.editor.querySelector('a')?.getAttribute('href')
        ]).toEqual([null, 'u'])
      } else {
        expect(reopened.editor.querySelector('h1'), md).not.toBeNull()
        if (!md.includes('\u00a0')) {
          expect(currentMarkdown(reopened.scope), md).toBe(md)
        }
      }
    }
  })
})
