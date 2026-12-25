// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  openEditorSurface as surface,
  quietRichMarkdownEditorHost
} from '../document/rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorScope } from '../document/document-scope'
import { blockMarkdown } from './html-block-markdown'
import { markdownToHtml } from './markdown-to-html'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { currentMarkdown } from '../editing/editor-content'
import { startEditorSurface } from '../editing/editor-surface'

// Plant nested list through paragraph.innerHTML, not editor HTML: normal parser closes p before ul and would silently flatten fixture. Assert actual nesting.
function nestedListSurface(paragraphMarkup: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  const paragraph = document.createElement('p')
  paragraph.innerHTML = paragraphMarkup
  editor.append(paragraph)
  return { scope, editor }
}

/** The item markup WebKit wraps the paragraph's text in: a styled span and a trailing break. */
const webkitItem = (text: string) =>
  `<li><span style="font-family: var(--font-sans);">${text}</span><br></li>`

describe('the editor document, from markdown and back', () => {
  it('renders and serializes nested bullet, ordered and task lists with indentation intact', () => {
    const markdown = [
      '- Parent',
      '  1. Ordered child',
      '     - [x] Done task',
      '     - [ ] Open task',
      '- Sibling'
    ].join('\n')

    const { scope, html } = surface(markdown)

    expect(html).toContain(
      '<ul><li><p>Parent</p><ol start="1"><li value="1" data-list-number="1"><p>Ordered child</p>'
    )
    expect(html).toContain('<ul data-type="taskList">')
    expect(html).toContain('<li><p>Sibling</p></li></ul>')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps a list saved two spaces under a numbered item nested and moves it to the content column', () => {
    const { scope } = surface(['10. Ten', '  - Detail', '11. Eleven'].join('\n'))

    expect(currentMarkdown(scope)).toBe(['10. Ten', '    - Detail', '11. Eleven'].join('\n'))
  })

  it('round-trips a code block inside a child of a numbered item', () => {
    const markdown = ['1. A', '   - B', '     ```', '     x', '     ```', '2. C'].join('\n')

    expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
  })

  it('keeps a quoted list saved two spaces under a numbered item as a list', () => {
    const { scope, editor } = surface(['> 1. A', '>   - B', '> 2. C'].join('\n'))

    expect(editor.querySelector('blockquote > ol > li > ul')?.textContent).toBe('B')
    expect(currentMarkdown(scope)).toBe(['> 1. A', '>    - B', '> 2. C'].join('\n'))
  })

  it('serializes a numbered list the engine nested inside a paragraph', () => {
    // The same capture with the Numbered list command: `<p><ol><li>...</li></ol></p>` on both.
    const { scope, editor } = nestedListSurface(
      `<ol>${webkitItem('first')}${webkitItem('second')}</ol>`
    )

    expect(editor.querySelector('ol')?.parentElement?.tagName).toBe('P')
    expect(currentMarkdown(scope)).toBe(['1. first', '2. second'].join('\n'))
  })

  it('reads a paragraph that holds a list and text around it as separate blocks', () => {
    // Captured two-return list exit leaves trailing div beside ul inside p; serialize surrounding inline text as paragraphs wherever it sits.
    const { scope, editor } = nestedListSurface(
      'before the list<ul><li>solo</li></ul><div>after the list</div>'
    )

    expect(editor.querySelector('ul')?.parentElement?.tagName).toBe('P')
    expect(currentMarkdown(scope)).toBe(
      ['before the list', '', '- solo', '', 'after the list'].join('\n')
    )
  })

  it('renders markdown entities as characters without double-escaping them', () => {
    const { html } = surface('R&D &amp; Sales and &lt;tag&gt;')

    expect(html).toContain('R&amp;D &amp; Sales and &lt;tag&gt;')
    expect(html).not.toContain('&amp;amp;')
  })

  it('leaves underscores inside a word alone instead of reading them as emphasis', () => {
    const markdown =
      'Set MAX_RETRY_COUNT in my_env_file.txt (파일_이름_규칙, नमस्ते_दुनिया_, x__y__z, __a__b, _foo_bar_)'
    const { scope, html } = surface(markdown)

    expect(currentMarkdown(scope)).toBe(markdown)
    expect(html).toBe(`<p>${markdown}</p>`)
    // A rejected underscore run stays text as a whole; its inner `_` must not open emphasis (`word_*(x)*_` on save).
    for (const [source, rendered] of [
      ['word__(x)__', 'word__(x)__'],
      ['__(x)__word', '__(x)__word'],
      ['word_(x)_', 'word_(x)_'],
      ['word__*x*__', 'word__<em>x</em>__']
    ]) {
      const edge = surface(source)
      expect(edge.html, source).toBe(`<p>${rendered}</p>`)
      expect(currentMarkdown(edge.scope), source).toBe(source)
    }
    // The control: underscores around a word still mark it.
    expect(surface('_one_ and __two__ and __init__.py').html).toBe(
      '<p><em>one</em> and <strong>two</strong> and <strong>init</strong>.py</p>'
    )
    // An underscore beside another one, not a word character, still marks (as CommonMark reads `__x_`).
    expect(surface('__x_ and _y__').html).toBe('<p>_<em>x</em> and <em>y</em>_</p>')
  })

  it('keeps underscores with a space inside their edge as text', () => {
    for (const markdown of [
      'Name: ___ Date: ___',
      '_ a_ and _b _',
      'x _ y_',
      '- [ ] sign here: __ / __'
    ]) {
      const { scope, html } = surface(markdown)
      expect(html, markdown).not.toMatch(/<(em|strong)>/)
      expect(currentMarkdown(scope), markdown).toBe(markdown)
    }
    const { scope, html } = surface('_ a _b_ and __c d__')
    expect(html).toBe('<p>_ a <em>b</em> and <strong>c d</strong></p>')
    expect(currentMarkdown(scope)).toBe('_ a *b* and **c d**')
  })

  it('writes the spaces and breaks at the edge of marked text outside its delimiters', () => {
    // CommonMark leaves `**hello **world` unclosed, so desktop and GitHub would show the asterisks.
    const { scope, editor } = surface('')
    for (const [typed, markdown] of [
      ['<p><b>hello </b>world and<i> more</i></p>', '**hello** world and *more*'],
      ['<p>a<b> </b>b<s>c<br></s>d</p>', 'a b~~c~~\nd'],
      ['<ul><li><p><b>do <br></b>it</p></li></ul>', '- **do** <br />it']
    ]) {
      editor.innerHTML = typed
      expect(currentMarkdown(scope), typed).toBe(markdown)
    }
  })

  it('keeps asterisks and tildes with a space inside their edge as text', () => {
    for (const markdown of ['area = 2 * 3 * 4', '**hello **world', '~~ a ~~']) {
      const { scope, html } = surface(markdown)
      expect(html, markdown).toBe(`<p>${markdown}</p>`)
      expect(currentMarkdown(scope), markdown).toBe(markdown)
    }
    // Only the rejected delimiter stays text; a later one that hugs its text still marks.
    const markdown = 'x * a *b* and **c **d** and 2 * `n` * 4'
    const { scope, html } = surface(markdown)
    expect(html).toBe(
      '<p>x * a <em>b</em> and **c <strong>d</strong> and 2 * <code>n</code> * 4</p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown)
    // Only the character just inside a delimiter counts, so text may start or end with `*` or `~`.
    for (const [marked, html] of [
      ['**~ 5 min** left', '<p><strong>~ 5 min</strong> left</p>'],
      ['~~* x~~ and *x ~*', '<p><s>* x</s> and <em>x ~</em></p>']
    ]) {
      const read = surface(marked)
      expect(read.html, marked).toBe(html)
      expect(currentMarkdown(read.scope), marked).toBe(marked)
    }
  })

  it('reads a fence whose info string has spaces as one code block and saves it unchanged', () => {
    const markdown = [
      'Before',
      '',
      '```js title="app.js"',
      'const __name__ = 1',
      '```',
      '',
      'After'
    ]
    const { scope, html } = surface(markdown.join('\n'))

    expect(html).toBe(
      '<p>Before</p>\n<pre data-language="js title=&quot;app.js&quot;"><code>const __name__ = 1</code></pre>\n<p>After</p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown.join('\n'))
  })

  it('keeps a code block in a quote as a code block while preserving adjacent lazy list and table alignment', () => {
    const { scope, editor } = surface(
      [
        '> Run this first:',
        '> * a',
        '> lazy',
        '> ```sh',
        '> pnpm install',
        '> pnpm dev',
        '> ```',
        '>',
        '> | Left | Center | Right |',
        '> | :--- | :---: | ---: |',
        '> | 1 | 2 | 3 |'
      ].join('\n')
    )

    const code = editor.querySelector('blockquote > pre')
    expect(code?.getAttribute('data-language')).toBe('sh')
    expect(code?.textContent).toBe('pnpm install\npnpm dev')
    expect(currentMarkdown(scope)).toBe(
      [
        '> Run this first:',
        '> * a',
        '> lazy',
        '>',
        '> ```sh',
        '> pnpm install',
        '> pnpm dev',
        '> ```',
        '>',
        '> | Left | Center | Right |',
        '> | :--- | :---: | ---: |',
        '> | 1 | 2 | 3 |'
      ].join('\n')
    )
  })

  it('round-trips a multiword code-fence info string containing backtick character references', () => {
    const markdown = ['```ts title=&#96;app&#x60;', 'const x = 1', '```'].join('\n')
    const { scope, editor } = surface(markdown)

    expect(editor.querySelector('pre')?.getAttribute('data-language')).toBe(
      'ts title=&#96;app&#x60;'
    )
    const saved = currentMarkdown(scope)
    expect(saved).toBe(markdown)
    expect(surface(saved).editor.querySelector('pre')?.getAttribute('data-language')).toBe(
      'ts title=&#96;app&#x60;'
    )

    // Even a literal backtick set in DOM data-language serializes safely as &#96;.
    editor.querySelector('pre')!.setAttribute('data-language', 'ts `unsafe`')
    const escaped = currentMarkdown(scope)
    expect(escaped).toBe(['```ts &#96;unsafe&#96;', 'const x = 1', '```'].join('\n'))
    expect(surface(escaped).editor.querySelector('pre')?.tagName).toBe('PRE')
  })

  it('reads a rule with spaces between its marks as a rule, ending a list above it', () => {
    const { scope, html } = surface(['- one', '* * *', '_ _ _', '- - item'].join('\n'))

    expect(html).toBe('<ul><li><p>one</p></li></ul>\n<hr>\n<hr>\n<ul><li><p>- item</p></li></ul>')
    expect(currentMarkdown(scope)).toBe(['- one', '---', '---', '- - item'].join('\n\n'))
  })

  // Nested `- - -` stays the item it was before, so a desktop note holding one saves unchanged.
  it('keeps a bullet typed as dashes a bullet rather than saving it as a rule', () => {
    const typed = surface('')
    typed.editor.innerHTML =
      '<ul><li><p>Plan</p><ul><li><p>- -</p></li><li><p>b</p></li></ul></li>' +
      '<li><p>--</p></li><li><p>- -</p></li><li><p>\\--</p></li></ul>'
    const saved = currentMarkdown(typed.scope)

    expect(saved).toBe(['- Plan', '  - - -', '  - b', '- \\--', '- \\- -', '- \\\\--'].join('\n'))
    const reopened = surface(saved)
    expect(reopened.html).toBe(typed.editor.innerHTML)
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  it('reads a heading or quote indented by up to three spaces as that block', () => {
    const { scope, html } = surface(['  ## Title', '', '   > Quoted'].join('\n'))

    expect(html).toBe('<h2>Title</h2>\n<blockquote><p>Quoted</p></blockquote>')
    expect(currentMarkdown(scope)).toBe(['## Title', '', '> Quoted'].join('\n'))
  })

  it('keeps an indented fence a code block, so its lines never read as a heading', () => {
    const { scope, html } = surface(
      [' ```sh', ' # install', ' npm i', ' ```', '', 'After text', '', '## Next'].join('\n')
    )

    expect(html).toBe(
      '<pre data-language="sh"><code># install\nnpm i</code></pre>\n<p>After text</p>\n<h2>Next</h2>'
    )
    const saved = currentMarkdown(scope)
    expect(saved).toBe(['```sh\n# install\nnpm i\n```', 'After text', '## Next'].join('\n\n'))
    expect(currentMarkdown(surface(saved).scope)).toBe(saved)
  })

  it('reads a ~~~ fence as code, so its lines save unchanged rather than as headings and lists', () => {
    const code = ['# not a heading', 'steps:', '  - run: make', '', '  - run: *x*', '```']
    const { scope, editor } = surface(['Notes', '~~~~yaml', ...code, '~~~~'].join('\n'))

    expect(editor.querySelector('pre')?.textContent).toBe(code.join('\n'))
    // Saved as a backtick fence, as every fence is, longer than the ``` line inside.
    expect(currentMarkdown(scope)).toBe(['Notes', '', '````yaml', ...code, '````'].join('\n'))
  })

  it.each([
    '<p>~~~ a</p>\n<p>after</p>',
    '<p><s>~x</s> y</p>\n<p>after</p>',
    '<ul><li><p>~~~ a</p></li></ul>\n<p>after</p>'
  ])('saves %s so its leading tildes read back as text, not a fence', (html) => {
    const typed = surface('')
    typed.editor.innerHTML = html

    expect(surface(currentMarkdown(typed.scope)).html).toBe(html)
  })

  it('joins a task line starting with ~~~ to its wrapped line, as no fence opens after a checkbox', () => {
    const { scope, editor } = surface('- [ ] ~~~ hi\n  more')

    expect(editor.querySelector('pre')).toBeNull()
    expect(editor.querySelector('li')?.textContent).toContain('more')
    expect(currentMarkdown(scope)).toBe('- [ ] ~~&#126; hi\n  more')
  })

  it('preserves explicit ordered-list numbering through the round trip', () => {
    const markdown = ['3. Third step', '4. Fourth step'].join('\n')
    const { scope, html } = surface(markdown)

    expect(html).toContain('<ol start="3">')
    expect(html).toContain('data-list-number="3"')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it.each([
    ['a bullet', '- Use the wrapper, never\n  raw tsc here.\n- Next', 2],
    ['a nested item', '- Parent\n  - Child that\n    wraps\n  - Child two\n- Last', 4],
    ['a task aligned to its text', '- [ ] Ship **the\n      release** now\n- [ ] Tag', 2],
    ['a numbered item', '9. Nine\n10. Ten that\n    wraps', 2],
    ['an unindented line', '- first  \nlazy\n  <img>', 1],
    ['text around a fence', '- Run\n  this:\n  ```sh\n  x\n  ```\n  then\n  that\n- Next', 2]
  ])('keeps %s wrapped where the source wrapped it', (_, markdown, items) => {
    const { scope, editor } = surface(markdown)

    expect(editor.children).toHaveLength(1)
    expect(editor.querySelectorAll('li')).toHaveLength(items)
    expect(currentMarkdown(scope)).toBe(markdown)
    // The control: a break typed into the same item still saves as one.
    editor.querySelector('li p')!.prepend('typed', document.createElement('br'))
    expect(currentMarkdown(scope)).toContain(' typed<br />')
  })

  it('keeps an item whole when a wrapped line is emptied or split by Enter', () => {
    const { scope, editor } = surface('- one\n  two\n  three')
    const paragraph = editor.querySelector('li p')!

    paragraph.childNodes[2]!.remove()
    expect(currentMarkdown(scope)).toBe('- one\n  three')
    paragraph.lastChild!.remove()
    paragraph.insertAdjacentHTML('afterend', '<p>three</p>')
    expect(currentMarkdown(scope)).toBe('- one<br />three')
  })

  it.each([
    ['- one\n  <br>\n- two', '- one\n  <br />\n- two'],
    ['1. one\n   <br/>\n2. two', '1. one\n   <br />\n2. two'],
    ['- one\n  two<br>\n- three', '- one\n  two<br />\n- three']
  ])('keeps the source <br> that ends a wrapped item in %j', (markdown, saved) => {
    const { scope, editor } = surface(markdown)

    expect(editor.querySelectorAll('li')).toHaveLength(2)
    expect(currentMarkdown(scope)).toBe(saved)
  })

  it.each(['</details>', '<div class="note">', '<!-- end -->', '<?php', '<![CDATA[x]]>', '<pre>'])(
    'ends a wrapped item at the HTML block %s, so a new item lands before it',
    (html) => {
      const { scope, editor } = surface(`- a\n- b\n${html}`)
      const list = editor.querySelector('ul')!

      expect(list.children).toHaveLength(2)
      list.insertAdjacentHTML('beforeend', '<li><p>c</p></li>')
      expect(currentMarkdown(scope)).toBe(`- a\n- b\n- c\n\n${html}`)
    }
  )

  it('ends a wrapped item at a table, and keeps a wrapped list item in a quote', () => {
    const table = surface('- one\n  two\n| a |\n| --- |\n| 1 |')
    expect(table.editor.querySelector('td')?.textContent).toBe('1')
    expect(currentMarkdown(table.scope)).toBe('- one\n  two\n\n| a |\n| --- |\n| 1 |')

    const quoted = surface('> - one\n>   two')
    expect(quoted.html).toBe(
      '<blockquote><ul><li><p>one<br data-wrap-indent="0">two</p></li></ul></blockquote>'
    )
    expect(currentMarkdown(quoted.scope)).toBe('> - one\n>   two')
  })

  it('serializes ordered lists from the parent start when item metadata is missing', () => {
    // Pasted list may set ol start only; without item attribute, position determines number.
    document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
    const editor = document.getElementById('editor')!
    editor.innerHTML = '<ol start="8"><li><p>Pasted step</p></li><li><p>Inserted step</p></li></ol>'

    expect(blockMarkdown(editor.firstElementChild!)).toBe(
      ['8. Pasted step', '9. Inserted step'].join('\n')
    )
  })

  it('makes progress on a marker with nothing after it, rather than reading it forever', () => {
    // Bare block markers pass isBlockStart but item/heading readers require text; ensure index advances as plain text instead of looping forever.
    const render = (markdown: string) =>
      runInNewContext(
        'markdownToHtml(scope, markdown)',
        {
          markdownToHtml,
          scope: createRichMarkdownEditorScope(quietRichMarkdownEditorHost()),
          markdown
        },
        { timeout: 250 }
      )
    expect(render('# ')).toBe('<p># </p>')
    expect(render('- ')).toBe('<p>- </p>')
    expect(render('1. ')).toBe('<p>1. </p>')
    // The control, so the guard is not swallowing the readers it falls back from.
    expect(render('# ok')).toBe('<h1>ok</h1>')
    expect(render('- ok')).toBe('<ul><li><p>ok</p></li></ul>')
  })

  it('keeps a backslash-escaped * or _ as text rather than opening emphasis', () => {
    const markdown = 'Multiply 5 \\* 3 \\* 2, then \\_hidden\\_ and \\\\*real*'
    const { scope, html } = surface(markdown)

    expect(html).toBe('<p>Multiply 5 \\* 3 \\* 2, then \\_hidden\\_ and \\\\<em>real</em></p>')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps emphasis typed right after a backslash through save and reopen', () => {
    const typed = surface('')
    typed.editor.innerHTML =
      '<p>C:\\<em>foo</em> a\\<strong>b</strong> <em>C:\\Users\\</em> \\\\<em>c</em></p>'
    const saved = currentMarkdown(typed.scope)

    expect(saved).toBe('C:\\\\*foo* a\\\\**b** *C:\\Users&#92;* \\\\*c*')
    const reopened = surface(saved)
    expect(reopened.html).toBe(
      '<p>C:\\\\<em>foo</em> a\\\\<strong>b</strong> <em>C:\\Users\\</em> \\\\<em>c</em></p>'
    )
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  it('escapes a backslash that a WebKit span ends before emphasis, but not before a typed *', () => {
    const span = '<span style="font-family: x;">C:\\</span>'
    const typed = surface('')
    typed.editor.innerHTML = `<p>${span}<em>foo</em></p><ul><li>${span}<em>bar</em><br></li></ul><p>C:\\<span>*star</span></p>`
    const saved = currentMarkdown(typed.scope)

    expect(saved).toBe(['C:\\\\*foo*', '', '- C:\\\\*bar*', '', 'C:\\*star'].join('\n'))
    const reopened = surface(saved)
    expect(reopened.editor.querySelectorAll('em')).toHaveLength(2)
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  it.each([
    ['<p>C:\\<span>\\</span><em>foo</em></p>', 'C:\\\\*foo*'],
    ['<p><span>a\\</span><span>\\</span><em>foo</em></p>', 'a\\\\*foo*'],
    ['<p>C:\\<span><!-- c --><em>foo</em></span></p>', 'C:\\\\*foo*'],
    ['<p>C:\\<span><span></span><em>foo</em></span></p>', 'C:\\\\*foo*']
  ])('keeps the italics after %s is saved and reopened', (html, expected) => {
    const typed = surface('')
    typed.editor.innerHTML = html
    const saved = currentMarkdown(typed.scope)

    expect(saved).toBe(expected)
    const reopened = surface(saved)
    expect(reopened.editor.querySelectorAll('em')).toHaveLength(1)
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  it('renders an image inside a link as a linked image, like a README badge', () => {
    const markdown =
      '[![CI](https://example.com/ci.svg)](https://example.com/actions) [![docs](docs/logo.png)](docs/README.md)'
    const { scope, editor } = surface(markdown)

    const links = editor.querySelectorAll('a')
    expect(links).toHaveLength(2)
    expect(links[0]!.getAttribute('href')).toBe('https://example.com/actions')
    expect(links[0]!.innerHTML).toBe('<img src="https://example.com/ci.svg" alt="CI">')
    expect(links[1]!.getAttribute('href')).toBe('docs/README.md')
    expect(links[1]!.querySelector('img')?.getAttribute('alt')).toBe('docs')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('renders link text without reading another link in it, so stacked link openers stay shallow', () => {
    const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
    const unclosed = markdownToHtml(scope, '[![a](b)'.repeat(10_000))
    expect(unclosed.match(/<a /g)).toBeNull()
    expect(unclosed.match(/<img /g)).toHaveLength(10_000)

    const closed = markdownToHtml(scope, `${'[![a](b)'.repeat(10_000)}](c)`)
    expect(closed.match(/<a /g)).toHaveLength(1)
    expect(closed.match(/<img /g)).toHaveLength(10_000)
  })

  it('reads italic inside bold, and bold inside italic, as both marks', () => {
    const markdown =
      '**a *b* c**, *d **e** f*, ***g***, ***bold** and italic* and ***h** and **i***'
    const { scope, html } = surface(markdown)

    expect(html).toBe(
      '<p><strong>a <em>b</em> c</strong>, <em>d <strong>e</strong> f</em>, <em><strong>g</strong></em>, <em><strong>bold</strong> and italic</em> and <em><strong>h</strong> and <strong>i</strong></em></p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it.each([
    'x *_**a**_* y',
    '*_**a_***',
    '*__**b** *c_',
    'x *\\__**b** *c\\_ y',
    '*a **b** `**` c*',
    '***bold***_x*_',
    '***Usage***: _file*name_',
    '***Usage***: [link](_)_(file*name)_',
    '***a***__*b*__',
    'foo*https://example.com/a**b**c*bar',
    'See **https://site.test/page**.',
    '**https://site.test**(`&amp;`).',
    '(*https://example.com*)',
    '*https://**',
    '**name _draft** then `&lt;_`',
    'Use **[** then `[x](&amp;)`',
    '- **a *b*<br />**',
    '- *first<br />second*',
    '- ***[b((*<br />***',
    '***a*** *~b~*',
    '__red___(!)_',
    '__a\\_b_ c__',
    '[a [b]](doc "C:\\Docs")',
    '[https://x](doc)',
    '![https://x](icon.png)',
    '![a \\[b](img)',
    '*https://x*bar',
    '**a _b** https://x/foo_',
    '(**a*)',
    '*.ts (*optional*)',
    '*a****b*',
    '**a **b**** c****'
  ])(
    'saves %s back unchanged when underscores, links, breaks or code sit around nested marks',
    (markdown) => {
      expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
    }
  )

  it('keeps long star runs shallow and round-trips typed edits around preserved underscore marks', () => {
    const longStars = `${'*'.repeat(1_200)}a${'*'.repeat(1_200)}`
    const rendered = surface(longStars)
    expect(rendered.editor.querySelectorAll('strong')).toHaveLength(1)
    expect(currentMarkdown(rendered.scope)).toBe(longStars)

    const typed = surface('**x**_label_')
    const em = typed.editor.querySelector('em')!
    const bareUrl = typed.editor.ownerDocument.createElement('a')
    bareUrl.setAttribute('href', 'https://example.test')
    bareUrl.setAttribute('data-bare-url', 'https://example.test')
    bareUrl.textContent = 'https://example.test'
    em.after(bareUrl)
    const saved = currentMarkdown(typed.scope)
    expect(saved).toBe('**x***label*https://example.test')
    expect(surface(saved).editor.querySelectorAll('em')).toHaveLength(1)

    // Adjacent identical marks coalesce and literal `*` inside a fallback `_` mark is encoded cleanly.
    const edited = surface('')
    edited.editor.innerHTML =
      '<p><b>a</b><b>b</b> <em>c</em><em>d</em> <s>e</s><s>f</s> version<b>.1</b> <em data-emphasis-delimiter="_">a*b</em>c</p>'
    const editedSaved = currentMarkdown(edited.scope)
    expect(editedSaved).toBe('**ab** *cd* ~~ef~~ versio&#110;**.1** *a&#42;b*c')
    expect(surface(editedSaved).html).toBe(
      '<p><strong>ab</strong> <em>cd</em> <s>ef</s> version<strong>.1</strong> <em>a*b</em>c</p>'
    )

    edited.editor.innerHTML =
      '<p><b>See!</b><b><a href="notes.md">Docs</a></b> <b><s>old</s></b>s</p>'
    const linkBoundarySaved = currentMarkdown(edited.scope)
    expect(surface(linkBoundarySaved).html).toBe(
      '<p><strong>See!<a href="notes.md">Docs</a></strong> <strong><s>old</s></strong>s</p>'
    )
    expect(surface('x *_**a**_* y').html).toBe(
      '<p>x <em><em data-emphasis-delimiter="_"><strong>a</strong></em></em> y</p>'
    )

    const listBreak = surface('- _first<br />second_')
    expect(listBreak.editor.querySelector('em')?.innerHTML).toBe(
      'first<br data-source-break="">second'
    )
    expect(currentMarkdown(listBreak.scope)).toBe('- *first<br />second*')

    // Emphasized bare URL stops before trailing word text; entity/control-obfuscated javascript: stays literal,
    // while workspace filenames containing ordinary spaces stay valid links.
    expect(surface('*https://x*bar').html).toBe(
      '<p><em><a href="https://x" data-bare-url="https://x">https://x</a></em>bar</p>'
    )
    expect(surface('[click](javascript&#58;alert(1))').editor.querySelector('a')).toBeNull()
    expect(
      surface(`[click](${'&#9;'.repeat(32)}javascript:alert(1))`).editor.querySelector('a')
    ).toBeNull()
    expect(surface('[![x](badge.svg)](javascript:)').editor.querySelector('img')).toBeNull()
    expect(surface('[note](Java Script: notes.md)').editor.querySelector('a')?.textContent).toBe(
      'note'
    )

    // Verify rendered marks (not just byte preservation), astral boundary encoding, wrappers, and strikethrough runs.
    expect(surface('***Usage***: _file*name_').html).toBe(
      '<p><em><strong>Usage</strong></em>: <em data-emphasis-delimiter="_">file*name</em></p>'
    )
    expect(surface('*.ts (*optional*)').html).toBe('<p>*.ts (<em>optional</em>)</p>')
    expect(surface('~~a~~~~b~~').html).toBe('<p><s>a</s><s>b</s></p>')
    expect(surface('_ab _ca_.__!').html).toBe('<p>_ab <em>ca</em>.__!</p>')
    expect(surface('a***b****').html).toBe('<p>a<em><strong>b</strong></em>*</p>')
    expect(surface('**a***b**c***').html).toBe('<p><strong>a</strong><em>b</em><em>c</em>**</p>')
    expect(surface('***one****two*').html).toBe('<p><em><strong>one</strong></em><em>two</em></p>')
    expect(surface('*width***height*').html).toBe('<p><em>width</em>*<em>height</em></p>')
    const longCompacted = `**hello ${'_word_ '.repeat(600)}world**`
    const compactedSurface = surface(longCompacted)
    expect(compactedSurface.editor.querySelectorAll('em')).toHaveLength(600)
    expect(compactedSurface.html.endsWith('world</strong></p>')).toBe(true)
    expect(currentMarkdown(compactedSurface.scope)).toBe(longCompacted)
    expect(surface(`_open ${'_a_ '.repeat(600)}`).editor.querySelectorAll('em')).toHaveLength(600)
    expect(surface('**a **b**** c*').html).toBe('<p>*<em>a <strong>b</strong>** c</em></p>')
    expect(surface('[![a \\[b](img)](doc)').editor.querySelector('a img')).not.toBeNull()
    const nestedCompact = `_open **outer _inner_ *mid* tail** ${'*x* '.repeat(160)}${'`a` '.repeat(900)}`
    const nestedCompactSurface = surface(nestedCompact)
    expect(nestedCompactSurface.editor.querySelector('strong')?.textContent).toBe(
      'outer inner mid tail'
    )
    expect(nestedCompactSurface.editor.querySelectorAll('em')).toHaveLength(162)
    expect(surface('***a **b**** c** **d****').html).toBe(
      '<p><em><strong>a <strong>b</strong>** c</strong> <strong>d</strong></em>*</p>'
    )
    const starCursorSplit = `_a*b_ ~~hold ${'_w_ '.repeat(160)}${'`a` '.repeat(900)}`
    expect(
      surface(starCursorSplit).editor.querySelector('em')?.getAttribute('data-emphasis-delimiter')
    ).toBe('_')
    const retainedPairCompact = `~~hold _a\\*b ${'`a` '.repeat(2100)}z_ ${'*x* '.repeat(130)}${'`a` '.repeat(900)}`
    expect(
      surface(retainedPairCompact)
        .editor.querySelector('em')
        ?.getAttribute('data-emphasis-delimiter')
    ).toBe('_')
    edited.editor.innerHTML =
      '<p><em><em></em></em>\\<strong>y</strong> <b>.</b>x__y__ <em><code>x</code></em><em><code>y</code>z_</em> <em><code>x</code></em><em><code>y</code></em>z \\<em><a href="https://example.com">x</a></em> \\!<a href="https://example.com">x</a></p><ul><li><a href="https://example.test/" data-bare-url="https://example.test/">https://example.test/&lt;br&gt;</a></li></ul>'
    const edgeEncoded = currentMarkdown(edited.scope)
    expect(edgeEncoded).toContain('[https://example.test/&lt;br>](https://example.test/)')
    expect(surface(edgeEncoded).html).toBe(
      '<p>\\\\<strong>y</strong> <strong>.</strong>x__y__ <em><code>x</code></em><em data-emphasis-delimiter="_"><code>y</code>z_</em> <em><code>x</code></em><em data-emphasis-delimiter="_"><code>y</code></em>z \\\\<em><a href="https://example.com">x</a></em> \\!<a href="https://example.com">x</a></p>\n<ul><li><p><a href="https://example.test/">https://example.test/&lt;br&gt;</a></p></li></ul>'
    )
    expect(surface('[![a](b.png) ![c](d.png)').editor.querySelectorAll('img')).toHaveLength(2)
    expect(surface('- *a<br />`b`*').editor.querySelector('em')?.innerHTML).toBe(
      'a<br data-source-break=""><code>b</code>'
    )
    expect(surface('*a\nhttps://x*file').editor.querySelector('em a')?.getAttribute('href')).toBe(
      'https://x'
    )
    expect(surface('_a\nhttps://x_file').editor.querySelector('a')?.getAttribute('href')).toBe(
      'https://x_file'
    )
    expect(surface('[x](\u00a0javascript:)').editor.querySelector('a')).toBeNull()

    const complex = surface('')
    complex.editor.innerHTML =
      '<p><b>x.</b>\u{10400} <b>x</b><i>(y)</i> <i>a</i><span><i>b</i></span> <i>c</i><i><br>d</i> <b>2*x + 3*y</b></p><ul><li><div>one</div><b></b><div>two</div></li></ul>'
    const complexSaved = currentMarkdown(complex.scope)
    expect(complexSaved).not.toContain('\udc00')
    expect(complexSaved).toContain('- one<br />two')
    const complexReopened = surface(complexSaved)
    expect(complexReopened.html).toContain('<strong>x.</strong>\u{10400}')
    expect(complexReopened.html).toContain('<strong>x</strong><em>(y)</em>')
    expect(complexReopened.html).toContain('<em>ab</em>')
    expect(complexReopened.html).toContain('<em>c</em><br><em>d</em>')
    expect(complexReopened.html).toContain('<strong>2*x + 3*y</strong>')
    expect(currentMarkdown(complexReopened.scope)).toBe(complexSaved)
  })

  it('keeps inner marks, links, code spans and escaped closers intact around nested delimiters', () => {
    expect(surface('***a** b *').html).toBe('<p>*<strong>a</strong> b *</p>')
    expect(surface('*a **b** `**` c*').html).toBe(
      '<p><em>a <strong>b</strong> <code>**</code> c</em></p>'
    )
    expect(surface('*a **b** c\\*').html).toBe('<p>*a <strong>b</strong> c\\*</p>')
    expect(surface('**a \\*b\\* c**').html).toBe('<p><strong>a \\*b\\* c</strong></p>')
    expect(surface('*a \\` **b** c* d`').html).toBe('<p>*a \\<code> **b** c* d</code></p>')
    expect(surface('**a *b* [![icon](icon.png)Label**bold**](url) c**').html).toBe(
      '<p><strong>a <em>b</em> <a href="url"><img data-workspace-path="icon.png" alt="icon">Label<strong>bold</strong></a> c</strong></p>'
    )
  })

  it('round-trips a table cell that holds a pipe, and the backslash that hid it', () => {
    // Escape cell backslashes before pipes so literal pipe remains distinct from row separator.
    const markdown = ['| a \\| b | c\\\\d |', '| --- | --- |', '| 1 \\| 2 | 3 |'].join('\n')
    const { scope, html } = surface(markdown)

    expect(html).toContain('<th>a | b</th><th>c\\\\d</th>')
    expect(html).toContain('<td>1 | 2</td><td>3</td>')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('ends a table before a heading with a pipe without dropping valid rows', () => {
    const markdown = [
      '| Item | State |',
      '| --- | --- |',
      '| Sample | Ready |',
      '```Staged``` | Waiting',
      '## Release | checklist'
    ].join('\n')
    const { scope, editor } = surface(markdown)

    expect(editor.querySelector('table + h2')?.textContent).toBe('Release | checklist')
    expect(currentMarkdown(scope)).toBe(
      '| Item | State |\n| --- | --- |\n| Sample | Ready |\n| `Staged` | Waiting |\n\n## Release | checklist'
    )
  })

  it('keeps the column alignment of a table when a cell is edited', () => {
    const table = (price: string) =>
      `| Item | Size | Price | Note |\n| :--- | :---: | ---: | --- |\n| Tea | L | ${price} | hot |`
    const { scope, editor } = surface(table('4'))
    editor.querySelectorAll('td')[2]!.textContent = '5'
    expect(currentMarkdown(scope)).toBe(table('5'))
  })

  it('saves the backslashes of a table cell as they were written', () => {
    const markdown = [
      '| Option | Default |',
      '| --- | --- |',
      '| `--exe-path` | `%LOCALAPPDATA%\\Programs\\Orca` |',
      '| digits | `\\d+` or \\d |',
      '| escaped | snake\\_case and C:\\\\dir |'
    ].join('\n')
    const { scope, editor } = surface(markdown)

    expect(Array.from(editor.querySelectorAll('td code'), (code) => code.textContent)).toEqual([
      '--exe-path',
      '%LOCALAPPDATA%\\Programs\\Orca',
      '\\d+'
    ])
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('still tells a typed backslash before a pipe from the pipe it would hide', () => {
    const { scope, editor } = surface(['| a |', '| --- |', '| b |'].join('\n'))
    editor.querySelector('td')!.textContent = 'x\\|y and z\\'
    const saved = currentMarkdown(scope)

    expect(saved).toBe(['| a |', '| --- |', '| x\\\\\\|y and z\\ |'].join('\n'))
    expect(surface(saved).editor.querySelector('td')?.textContent).toBe('x\\|y and z\\')
  })

  it('keeps a body cell past the header row, at top level and in a quote beside a code block', () => {
    const table = ['| key |', '| --- |', '| keep | DO_NOT_DROP |']
    const quoted = [...table, '```sh', 'pnpm dev', '```'].map((line) => `> ${line}`)
    const quotedSaved = [...quoted.slice(0, 3), '>', ...quoted.slice(3)]

    expect(currentMarkdown(surface(table.join('\n')).scope)).toBe(table.join('\n'))
    expect(currentMarkdown(surface(quotedSaved.join('\n')).scope)).toBe(quotedSaved.join('\n'))
    expect(currentMarkdown(surface(quoted.join('\n')).scope)).toBe(quotedSaved.join('\n'))
  })

  it('writes a bare URL back as it was read, not as a link to itself', () => {
    const markdown = [
      'See https://example.com/docs for more.',
      '[docs]: https://example.com/docs',
      '[setup](https://example.com/setup) and [https://example.com](https://example.com)'
    ].join('\n\n')
    const { scope, editor, html } = surface(markdown)

    expect(html).toContain('>https://example.com/docs</a> for more.')
    expect(currentMarkdown(scope)).toBe(markdown)

    // Fixing a typo inside the URL edits the link's text, not its href; the typed text is what saves.
    editor.querySelector('a')!.textContent = 'https://example.com/guide'
    expect(currentMarkdown(scope).split('\n\n')[0]).toBe('See https://example.com/guide for more.')

    // Relabeling it keeps the URL as a link.
    editor.querySelector('a')!.textContent = 'the docs'
    expect(currentMarkdown(scope).split('\n\n')[0]).toBe(
      'See [the docs](https://example.com/docs) for more.'
    )

    // Marking part of the URL keeps the link, so the marks never become part of its address.
    editor.querySelector('a')!.innerHTML = 'https://example.com/<b>docs</b>'
    expect(currentMarkdown(scope).split('\n\n')[0]).toBe(
      'See [https://example.com/**docs**](https://example.com/docs) for more.'
    )
  })

  it('reads a quoted title after a link or image address as its title, not part of the address', () => {
    const markdown =
      '[Docs](https://example.com/docs "Read the docs") and ![Logo](https://example.com/logo.png "Logo")'
    const { scope, html } = surface(markdown)

    expect(html).toBe(
      '<p><a href="https://example.com/docs" title="Read the docs">Docs</a> and <img src="https://example.com/logo.png" title="Logo" alt="Logo"></p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('encodes unsafe characters in link and image titles so they round-trip on save', () => {
    const pasted = surface('')
    pasted.editor.innerHTML = '<p><a href="https://x.com" title="a (b)">a</a></p>'
    const savedParen = currentMarkdown(pasted.scope)

    expect(savedParen).toBe('[a](https://x.com "a (b&#41;")')
    expect(surface(savedParen).editor.querySelector('a')?.getAttribute('title')).toBe('a (b)')

    pasted.editor.innerHTML = '<p><a href="https://x.com" title=\'say "hi"\'>a</a></p>'
    const savedQuote = currentMarkdown(pasted.scope)
    expect(savedQuote).toBe('[a](https://x.com "say &quot;hi&quot;")')
    expect(surface(savedQuote).editor.querySelector('a')?.getAttribute('title')).toBe('say "hi"')

    const source =
      '[Docs](https://x.com "say &quot;hi&quot; &#41; \\path") and ![Pic](https://x.com/a.png "a &#41; &#92; b")'
    const opened = surface(source)
    const resaved = currentMarkdown(opened.scope)
    expect(resaved).toBe(
      '[Docs](https://x.com "say &quot;hi&quot; &#41; &#92;path") and ![Pic](https://x.com/a.png "a &#41; &#92; b")'
    )
    const reopened = surface(resaved)
    expect(reopened.editor.querySelector('a')?.getAttribute('title')).toBe('say "hi" ) \\path')
    expect(reopened.editor.querySelector('img')?.getAttribute('title')).toBe('a ) \\ b')

    // A title spelling out a character reference keeps it literal instead of decoding it on the next open.
    const spelled = '[a](https://x.com "&amp;quot; &amp;#41; Tom & Jerry")'
    const spelledOpen = surface(spelled)
    expect(spelledOpen.editor.querySelector('a')?.getAttribute('title')).toBe(
      '&quot; &#41; Tom & Jerry'
    )
    expect(currentMarkdown(spelledOpen.scope)).toBe(spelled)

    // Bare carriage return / newline in DOM title is normalized to space instead of breaking markdown.
    pasted.editor.innerHTML = '<p><a href="https://x.com">a</a></p>'
    pasted.editor.querySelector('a')!.setAttribute('title', 'line1\rline2\nline3')
    expect(currentMarkdown(pasted.scope)).toBe('[a](https://x.com "line1 line2 line3")')
  })

  it('saves and reloads a pasted plain title', () => {
    const pasted = surface('')
    pasted.editor.innerHTML = '<p><a href="https://x.com" title="Read the docs">a</a></p>'
    const saved = currentMarkdown(pasted.scope)

    expect(saved).toBe('[a](https://x.com "Read the docs")')
    expect(surface(saved).html).toBe(pasted.editor.innerHTML)
  })

  it('keeps square brackets in a link label and image alt through save and reopen', () => {
    const pasted = surface('')
    pasted.editor.innerHTML =
      '<p><a href="https://x.com">see [draft] and [x](y)</a> <a href="https://y.com"><b>a [b]</b> c</a></p>' +
      '<p><img src="https://x.com/a.png" alt="a ] b [c]"> <a href="https://z.com"><img src="https://x.com/b.png" alt="[d]"></a></p>'
    const saved = currentMarkdown(pasted.scope)

    expect(saved).toBe(
      '[see &#91;draft&#93; and &#91;x&#93;(y)](https://x.com) [**a &#91;b&#93;** c](https://y.com)\n\n' +
        '![a &#93; b [c&#93;](https://x.com/a.png) [![&#91;d&#93;](https://x.com/b.png)](https://z.com)'
    )
    const reopened = surface(saved)
    const links = reopened.editor.querySelectorAll('a')
    expect(Array.from(links, (link) => [link.getAttribute('href'), link.textContent])).toEqual([
      ['https://x.com', 'see [draft] and [x](y)'],
      ['https://y.com', 'a [b] c'],
      ['https://z.com', '']
    ])
    const images = reopened.editor.querySelectorAll('img')
    expect(Array.from(images, (image) => image.getAttribute('alt'))).toEqual(['a ] b [c]', '[d]'])
    expect(images[1]!.parentElement).toBe(links[2])
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  // Brackets the reader already takes as part of a label must not gain a reference on save.
  it('saves a label whose brackets already read as one link exactly as written', () => {
    const markdown =
      '[a \\[b](https://x.com) and [![c \\[d](https://x.com/a.png) e](https://y.com) and ' +
      '[f ![g](javascript:alert(1)) `[h]`](https://z.com) and [https://x.test/[i]](https://w.com)\n\n' +
      '[see [draft]](https://x.com) and https://x.test/a[1] and ![j [k](https://x.com/b.png)'
    const { scope, editor } = surface(markdown)
    const links = editor.querySelectorAll('a:not([data-bare-url])')

    expect(Array.from(links, (link) => link.getAttribute('href'))).toEqual([
      'https://x.com',
      'https://y.com',
      'https://z.com'
    ])
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps a javascript: link or image as the text it was written as', () => {
    const markdown =
      'Drag [Reader mode](javascript:void(0)) or ![pixel](javascript:alert(1)) beside [docs](https://example.com)'
    const { scope, html } = surface(markdown)

    expect(html).toBe(
      '<p>Drag [Reader mode](javascript:void(0)) or ![pixel](javascript:alert(1)) beside <a href="https://example.com">docs</a></p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('ends a URL written in angle brackets before the closing bracket', () => {
    const markdown = 'Docs: <https://example.com/guide?a=1#top>.'
    const { scope, editor } = surface(markdown)

    const link = editor.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://example.com/guide?a=1#top')
    expect(link?.textContent).toBe('https://example.com/guide?a=1#top')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it("writes a quote's blank lines as a bare marker and reads them back nested", () => {
    const quote = ['> First paragraph', '>', '> Second paragraph'].join('\n')
    const quoted = surface(quote)
    expect(quoted.html).toBe(
      '<blockquote><p>First paragraph</p>\n<p>Second paragraph</p></blockquote>'
    )
    expect(currentMarkdown(quoted.scope)).toBe(quote)

    const quotedCode = ['> ```js', '> const a = 1', '>', '> const b = 2', '> ```'].join('\n')
    expect(currentMarkdown(surface(quotedCode).scope)).toBe(quotedCode)

    const nested = ['> > First paragraph', '> >', '> > Second paragraph'].join('\n')
    const nestedHtml =
      '<blockquote><blockquote><p>First paragraph</p>\n<p>Second paragraph</p></blockquote></blockquote>'
    const read = surface(nested)
    expect(read.html).toBe(nestedHtml)
    expect(currentMarkdown(read.scope)).toBe(nested)

    // Notes saved before carry a trailing space on the blank line; they still read nested and save clean.
    const saved = surface(['> > First paragraph', '> > ', '> > Second paragraph'].join('\n'))
    expect(saved.html).toBe(nestedHtml)
    expect(currentMarkdown(saved.scope)).toBe(nested)
  })
})
