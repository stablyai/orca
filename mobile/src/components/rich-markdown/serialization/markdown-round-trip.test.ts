// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  openEditorSurface as surface,
  quietRichMarkdownEditorHost
} from '../document/rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorScope } from '../document/document-scope'
import { markdownToHtml } from './markdown-to-html'
import { currentMarkdown } from '../editing/editor-content'
import { withSourceStyle } from '../source-style'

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
      '<p>\\\\<strong>y</strong> <strong>.</strong>x__y__ <em><code>x</code></em><em data-emphasis-delimiter="_"><code>y</code>z_</em> <em><code>x</code></em><em data-emphasis-delimiter="_"><code>y</code></em>z \\\\<em><a href="https://example.com">x</a></em> \\!<a href="https://example.com">x</a></p>\n<ul><li><p><a href="https://example.test/">https://example.test/<span data-spelled-angle="&amp;lt;">&lt;</span>br&gt;</a></p></li></ul>'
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

  it('keeps a javascript: link or image as the text it was written as', () => {
    const markdown =
      'Drag [Reader mode](javascript:void(0)) or ![pixel](javascript:alert(1)) beside [docs](https://example.com)'
    const { scope, html } = surface(markdown)

    expect(html).toBe(
      '<p>Drag [Reader mode](javascript:void(0)) or ![pixel](javascript:alert(1)) beside <a href="https://example.com">docs</a></p>'
    )
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('saves an edited note with every line nobody edited as the file spells it', async () => {
    const file = [
      '---\ntitle: "Shop"\n---\n',
      'Books, records.\r\n',
      '* Fast: _under_ 50 ms',
      '* Small\r\n',
      '~~~sh\r\nnpm start\r\n~~~\r\n',
      '| Name | Default |',
      '|------|--------:|',
      '| PORT | 3000 |\r\n',
      '- [X] __books__ &amp; more',
      ''
    ].join('\r\n')
    const { scope, editor } = surface(file.slice(file.indexOf('Books')))
    editor.querySelector('p')!.append(' Tickets.')
    editor.querySelector('ul')!.insertAdjacentHTML('beforeend', '<li><p>New</p></li>')
    const head = file.slice(0, file.indexOf('Books'))
    const edited = `${head}${currentMarkdown(scope).replace(/\n/g, '\r\n')}\r\n`

    expect(await withSourceStyle(file, edited)).toBe(
      file.replace('records.', 'records. Tickets.').replace('* Small', '* Small\r\n* New')
    )
  })
})
