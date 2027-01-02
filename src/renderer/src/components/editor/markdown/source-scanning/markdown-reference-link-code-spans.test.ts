// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../../rich-markdown/schema/rich-markdown-extensions'
import { hasMarkdownReferenceDefinitionLines } from './markdown-reference-link-normalization'

type ExtractedLink = { text: string; href: string; title: string | null }
type ExtractedImage = { alt: string; src: string; title: string | null }

function inspectMarkdown(
  source: string,
  codec = createRichMarkdownEditorCodec()
): {
  markdown: string
  links: ExtractedLink[]
  images: ExtractedImage[]
  codeBlocks: string[]
  inlineCodes: string[]
  text: string
} {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    editor.state.doc.check()
    const links: ExtractedLink[] = []
    const images: ExtractedImage[] = []
    const codeBlocks: string[] = []
    const inlineCodes: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'codeBlock') {
        codeBlocks.push(node.textContent)
      }
      if (node.type.name === 'image') {
        images.push({
          alt: String(node.attrs.alt ?? ''),
          src: String(node.attrs.src ?? ''),
          title: node.attrs.title ? String(node.attrs.title) : null
        })
      }
      if (node.isText && node.text) {
        if (node.marks.some((mark) => mark.type.name === 'code')) {
          inlineCodes.push(node.text)
        }
        const link = node.marks.find((mark) => mark.type.name === 'link')
        if (link) {
          links.push({
            text: node.text,
            href: String(link.attrs.href ?? ''),
            title: link.attrs.title ? String(link.attrs.title) : null
          })
        }
      }
    })
    return {
      markdown: editor.getMarkdown().trimEnd(),
      links,
      images,
      codeBlocks,
      inlineCodes,
      text: editor.state.doc.textContent
    }
  } finally {
    editor.destroy()
  }
}

describe('rich markdown reference links', () => {
  it('keeps reference-looking inline code literal while expanding adjacent prose references', () => {
    const source =
      '`[docs]` and ``[docs][manual] ` example`` and [docs]\n\n[docs]: https://example.com/docs\n[manual]: https://example.com/manual\n'
    const result = inspectMarkdown(source)
    expect(result.inlineCodes).toEqual(['[docs]', '[docs][manual] ` example'])
    expect(result.links).toEqual([{ text: 'docs', href: 'https://example.com/docs', title: null }])
    expect(result.markdown).toBe(
      '`[docs]` and ``[docs][manual] ` example`` and [docs](https://example.com/docs)'
    )
  })

  it('protects a route parameter only inside a matched link destination', () => {
    const source =
      'Open [Page](app/users/[id]/page.tsx). Use ](path "[id]") and [id].\n\n[id]: /guide/ids\n'
    const result = inspectMarkdown(source)
    expect(result.links).toEqual([
      { text: 'Page', href: 'app/users/[id]/page.tsx', title: null },
      { text: 'id', href: '/guide/ids', title: null },
      { text: 'id', href: '/guide/ids', title: null }
    ])
    expect(result.markdown).toBe(
      'Open [Page](app/users/[id]/page.tsx). Use ](path "[id](/guide/ids)") and [id](/guide/ids).'
    )
  })

  it('does not pair the tail of an unmatched backtick run with a later code span', () => {
    const source = '`` a ` [docs] ` [docs]\n\n[docs]: https://example.com/docs\n'
    const result = inspectMarkdown(source)
    expect(result.inlineCodes).toEqual(['[docs]'])
    expect(result.links).toEqual([{ text: 'docs', href: 'https://example.com/docs', title: null }])
  })

  it.each([
    'A <!-- it`s --> See [docs] and `x` too.',
    '<img title="5` tall" src="a.png"> See [docs] and press ` now.',
    '[y](https://a.co/u`v) then [docs] and `x`.',
    '[y](https://a.co "it`s") then [docs] and `x`.',
    '[y](https://a.co/u_(v)`w) then [docs] and `x`.',
    '[y](https://a.co/u_(v(w))`x) then [docs] and `x`.',
    '[y](https://a.co (it`s)) then [docs] and `x`.',
    'call [cmd](`npm run`) then [docs] and `x`.',
    '<https://a.co/`x> then [docs] and `y`.'
  ])('expands references after a literal backtick in %s', (source) => {
    const result = inspectMarkdown(`${source}\n\n[docs]: https://e.co`)
    expect(result.links).toContainEqual({ text: 'docs', href: 'https://e.co', title: null })
  })

  it('protects a reference in a link title only while the title stays in its block', () => {
    const title = 'first\n\nSee [STA-123] here'
    for (const broken of [`"${title}"`, `'${title}'`, `(${title})`]) {
      const source = `[a](https://example.com ${broken})\n\n[STA-123]: https://e.co/STA-123`
      const result = inspectMarkdown(source)
      expect(result.links).toContainEqual({
        text: 'STA-123',
        href: 'https://e.co/STA-123',
        title: null
      })
    }
    for (const legal of ['"first\nSee [id] here"', '"first\n2. See [id] here"']) {
      const source = `[Page](app/users/[id]/page.tsx ${legal})\n\n[id]: /guide/ids`
      const result = inspectMarkdown(source)
      expect(result.links).toEqual([
        {
          text: 'Page',
          href: 'app/users/[id]/page.tsx',
          title: legal.slice(1, -1)
        }
      ])
    }
  })

  it('keeps bracketed text literal in plain indented and fenced code blocks', () => {
    const source = [
      '    see [docs] in indented code',
      '',
      '```',
      'see [docs] in fenced code',
      '```',
      '',
      'And real [docs] here.',
      '',
      '[docs]: /guide'
    ].join('\n')
    const result = inspectMarkdown(source)
    expect(result.codeBlocks).toEqual(['see [docs] in indented code', 'see [docs] in fenced code'])
    expect(result.links).toEqual([{ text: 'docs', href: '/guide', title: null }])
  })

  it('keeps escaped brackets literal and resolves pipe-table references without breaking table targets', () => {
    const source = [
      'Literal \\[docs\\] and real [docs].',
      '',
      '| Item | Target |',
      '| ---- | ------ |',
      '| [docs] | [Page](https://example.org/a\\|b) |',
      '',
      '[docs]: /guide'
    ].join('\n')
    const result = inspectMarkdown(source)
    expect(result.text).toContain('Literal [docs] and real docs.')
    expect(result.links).toEqual([
      { text: 'docs', href: '/guide', title: null },
      { text: 'docs', href: '/guide', title: null },
      { text: 'Page', href: 'https://example.org/a|b', title: null }
    ])
  })

  it('resolves shortcut, collapsed, full, and image reference links with CRLF and lone CR', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      const source = [
        'Shortcut [docs], collapsed [docs][], full [the manual][docs], image ![Logo][logo].',
        '',
        '[docs]: /guide "Guide"',
        '[logo]: /logo.png "Logo title"'
      ].join(eol)
      const result = inspectMarkdown(source)
      expect(result.links).toEqual([
        { text: 'docs', href: '/guide', title: 'Guide' },
        { text: 'docs', href: '/guide', title: 'Guide' },
        { text: 'the manual', href: '/guide', title: 'Guide' }
      ])
      expect(result.images).toEqual([{ alt: 'Logo', src: '/logo.png', title: 'Logo title' }])
    }
  })

  it('keeps task checkboxes distinct from explicit reference links', () => {
    const source = [
      '- [ ] Pending [docs]',
      '- [x] Done [docs][ref]',
      '',
      '[x]: /checked',
      '[docs]: /guide',
      '[ref]: /ref'
    ].join('\n')
    const result = inspectMarkdown(source)
    expect(result.links).toEqual([
      { text: 'docs', href: '/guide', title: null },
      { text: 'docs', href: '/ref', title: null }
    ])
    expect(result.markdown).toBe('- [ ] Pending [docs](/guide)\n- [x] Done [docs](/ref)')
  })

  it('resolves forward definitions across lists, tasks, nested mixed tasks, and blockquotes', () => {
    const source = [
      '- Bullet [docs]',
      '1. Ordered [docs]',
      '- [ ] Task [docs]',
      '',
      '- plain',
      '- [ ] mixed parent',
      '',
      '  nested [docs]',
      '',
      '- outer',
      '  - plain',
      '  - [ ] nested mixed task',
      '',
      '    deep [docs]',
      '',
      '> Quoted [docs]',
      '',
      '[docs]: /guide'
    ].join('\n')
    const result = inspectMarkdown(source)
    expect(result.links).toHaveLength(6)
    expect(result.links.every((link) => link.href === '/guide')).toBe(true)
    expect(result.markdown).toContain('nested [docs](/guide)')
    expect(result.markdown).toContain('deep [docs](/guide)')
    expect(result.markdown).toContain('> Quoted [docs](/guide)')
  })

  it('keeps a next-line parenthesized sentence literal after a single-line definition', () => {
    const source = '## Heading\n[docs]: https://example.com/docs\n(kept words)\n\nSee [docs]'
    const result = inspectMarkdown(source)
    expect(result.text).toContain('(kept words)')
    expect(result.links).toEqual([{ text: 'docs', href: 'https://example.com/docs', title: null }])
  })

  it('follows CommonMark for duplicate definitions, unused definitions, paragraph-glued definitions, and envelope targets', () => {
    const duplicate = inspectMarkdown('See [docs].\n\n[docs]: /first\n[docs]: /second')
    expect(duplicate.links).toEqual([{ text: 'docs', href: '/first', title: null }])

    const unused = inspectMarkdown('Plain text.\n\n[unused]: /nowhere')
    expect(unused.links).toEqual([])
    expect(unused.markdown).toBe('Plain text.')

    const glued = inspectMarkdown('Paragraph line\n[docs]: /guide\n\nSee [docs].')
    expect(glued.links).toEqual([])
    expect(glued.text).toContain('[docs]: /guide')

    const envelope = inspectMarkdown(
      'See [a][r1] and [b][r2].\n\n[r1]: <guide.pdf>\n[r2]: a.md "[[Doc]]"'
    )
    expect(envelope.links).toEqual([
      { text: 'a', href: 'guide.pdf', title: null },
      { text: 'b', href: 'a.md', title: '[[Doc]]' }
    ])
    expect(envelope.markdown).toBe('See [a](guide.pdf) and [b](a.md "[[Doc]]").')
  })

  it('serializes reference links and images inside details summaries as full inline links on save', () => {
    const source = [
      '<details>',
      '<summary>See [docs] and **bold [guide][ref]** and ![Logo][logo]</summary>',
      '',
      'Body [docs]',
      '',
      '</details>',
      '',
      '[docs]: /guide',
      '[ref]: https://example.com/ref',
      '[logo]: /logo.png'
    ].join('\n')
    const result = inspectMarkdown(source)
    expect(result.markdown).toBe(
      [
        '<details>',
        '<summary>See [docs](/guide) and **bold [guide](https://example.com/ref)** and ![Logo](/logo.png)</summary>',
        '',
        'Body [docs](/guide)',
        '',
        '</details>'
      ].join('\n')
    )
    const reopened = inspectMarkdown(result.markdown)
    expect(reopened.links).toEqual([
      { text: 'docs', href: '/guide', title: null },
      { text: 'guide', href: 'https://example.com/ref', title: null },
      { text: 'docs', href: '/guide', title: null }
    ])
    expect(reopened.images).toEqual([{ alt: 'Logo', src: '/logo.png', title: null }])
  })

  it('does not leak definitions across documents when reusing one codec', () => {
    const codec = createRichMarkdownEditorCodec()
    const first = inspectMarkdown('- plain\n- [ ] parent\n\n  see [docs]\n\n[docs]: /guide', codec)
    expect(first.links).toEqual([{ text: 'docs', href: '/guide', title: null }])

    const second = inspectMarkdown('- plain\n- [ ] parent\n\n  see [docs]', codec)
    expect(second.links).toEqual([])
    expect(second.markdown).toBe('- plain\n\n- [ ] parent\n\n  see [docs]')

    const third = inspectMarkdown('See [docs].', codec)
    expect(third.links).toEqual([])
    expect(third.markdown).toBe('See [docs].')
  })

  it.each([
    [
      'a mixed list inside a task',
      '- [ ] parent\n  - plain\n  - [ ] task\n\n    see [docs]\n\n[docs]: /guide',
      'docs'
    ],
    ['a padded full reference', '[a][ docs ]\n\n[docs]: /guide', 'a'],
    ['a padded shortcut', '[ docs ]\n\n[docs]: /guide', ' docs '],
    ['a padded definition', '[docs]\n\n[ docs ]: /guide', 'docs']
  ])('keeps the target of %s', (_name, source, text) => {
    expect(inspectMarkdown(source).links).toEqual([{ text, href: '/guide', title: null }])
  })

  it.each([
    ['[<b>docs</b>][docs]\n\n[docs]: /guide', '[<b>docs</b>](/guide)'],
    ['[<b>docs</b>]\n\n[<b>docs</b>]: /guide', '[<b>docs</b>](/guide)'],
    ['*a [b*c][docs] d*\n\n[docs]: /guide', '*a [b*c](/guide) d*'],
    [
      '*a [b*c <b>d</b>] z*\n\n[b*c <b>d</b>]: /guide',
      '*a [b\\*c](/guide)* [<b>*d*</b>](/guide) *z*'
    ],
    [
      '*a [b*c <b>d</b>][docs] z*\n\n[docs]: /guide',
      '*a [b\\*c](/guide)* [<b>*d*</b>](/guide) *z*'
    ],
    [
      '*a [b\\[*c <b>d</b>] z*\n\n[b\\[*c <b>d</b>]: /guide',
      '*a [b\\[\\*c](/guide)* [<b>*d*</b>](/guide) *z*'
    ],
    ['[docs]<br>\n\n[docs]: /guide', '[docs](/guide)<br>'],
    ['<b>[docs]</b>\n\n[docs]: /guide', '<b>[docs](/guide)</b>'],
    ['[a]<br>\n\n[a]: /guide', '[a](/guide)<br>'],
    ['[docs]<i>more</i>\n\n[docs]: /guide', '[docs](/guide)<i>more</i>'],
    ['[docs]<!-- c -->\n\n[docs]: /guide', '[docs](/guide)<!-- c -->'],
    ['[docs][docs]<br>\n\n[docs]: /guide', '[docs](/guide)<br>'],
    ['[a <b>b</b>]<br>\n\n[a <b>b</b>]: /guide', '[a <b>b</b>](/guide)<br>']
  ])('saves the whole label of %j as the link', (source, saved) => {
    expect(inspectMarkdown(source).markdown).toBe(saved)
  })

  it('uses the first definition when a task item ends right before it', () => {
    const source = '- [ ] [docs]\n[docs]: /early\n\n[docs]: /guide'
    expect(inspectMarkdown(source).links).toEqual([{ text: 'docs', href: '/early', title: null }])
  })

  it('does not resolve a later standalone lex with the last document', () => {
    const codec = createRichMarkdownEditorCodec()
    inspectMarkdown('- plain\n- [ ] task\n\n  [docs]\n\n[docs]: /stale', codec)
    expect(JSON.stringify(codec.marked.lexer('see [docs]'))).not.toContain('/stale')
  })

  it.each([
    '<details>\n<summary><b>[docs]</b></summary>\n\nBody\n\n</details>',
    '<details>\n<summary><b>Title</b></summary>\n\nBody [guide][docs]\n\n</details>'
  ])('keeps the definition that raw HTML refers to: %j', (html) => {
    const source = `${html}\n\n[docs]: /guide "Guide"`
    const { markdown } = inspectMarkdown(`${source}\n[unused]: /nowhere`)
    expect(markdown).toBe(source)
    expect(inspectMarkdown(markdown).markdown).toBe(source)
  })

  it.each([10, 100])('saves a definition shared by %i raw HTML blocks once', (count) => {
    const blocks = '<details>\n<summary><b>[docs]</b></summary>\n\nBody\n\n</details>\n\n'.repeat(
      count
    )
    const source = `${blocks}[docs]: /${'x'.repeat(10 * count)}`
    const { markdown } = inspectMarkdown(source)
    expect(markdown).toBe(source)
    expect(inspectMarkdown(markdown).markdown).toBe(source)
  })

  it('keeps a shared definition until the last raw HTML block that refers to it is deleted', () => {
    const codec = createRichMarkdownEditorCodec()
    const first = '<details>\n<summary><b>[docs]</b></summary>\n\nBody\n\n</details>'
    const second = first.replace('docs', 'Docs')
    const source = `${first}\n\nMiddle\n\n${second}\n\nEnd\n\n[docs]: /guide`
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(source, codec),
      contentType: 'markdown'
    })
    const deleteFirstRawBlock = (): void => {
      const index = editor.state.doc.children.findIndex(
        (node) => node.type.name === 'rawMarkdownHtmlBlock'
      )
      const from = editor.state.doc.children
        .slice(0, index)
        .reduce((size, node) => size + node.nodeSize, 0)
      editor.commands.deleteRange({ from, to: from + editor.state.doc.child(index).nodeSize })
    }
    try {
      expect(editor.getMarkdown()).toBe(source)
      deleteFirstRawBlock()
      expect(editor.getMarkdown()).toBe(`Middle\n\n${second}\n\nEnd\n\n[Docs]: /guide`)
      deleteFirstRawBlock()
      expect(editor.getMarkdown()).toBe('Middle\n\nEnd')
    } finally {
      editor.destroy()
    }
  })

  it('keeps definitions when a raw HTML block is cut and pasted, and ignores forged ones', () => {
    const codec = createRichMarkdownEditorCodec()
    const block = '<details>\n<summary><b>[docs]</b></summary>\n\nBody\n\n</details>'
    const source = `${block}\n\n[docs]: /guide "A \\"b\\" <c>"`
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(source, codec),
      contentType: 'markdown'
    })
    try {
      const copied = document.createElement('div')
      copied.innerHTML = editor.getHTML()
      expect(copied.textContent).toBe(block)
      editor.commands.setContent(copied.innerHTML)
      expect(editor.getMarkdown()).toBe(source)

      const copiedBlock = copied.querySelector('[data-raw-markdown-html-definitions]')!
      for (const forged of [
        '{',
        'null',
        '{"label":"docs"}',
        '[null]',
        '[{"label":"docs","href":1}]',
        '[{"label":"docs","href":"/x","title":1}]',
        '[{"label":"docs","href":"/x\\n\\n# Injected"}]',
        '[{"label":"docs","href":"/x","title":"a\\n\\n# Injected"}]',
        '[{"label":"other]: /x\\n\\n# Injected","href":"/x"}]'
      ]) {
        copiedBlock.setAttribute('data-raw-markdown-html-definitions', forged)
        editor.commands.setContent(copied.innerHTML)
        expect(editor.getMarkdown()).toBe(block)
      }
    } finally {
      editor.destroy()
    }
  })

  it('keeps the definition of a shortcut before an unfinished target in raw HTML', () => {
    const source =
      '<details>\n<summary><b>Title</b></summary>\n\n[docs](<missing)\n\n</details>\n\n[docs]: /guide'
    const { markdown } = inspectMarkdown(source)
    expect(markdown).toBe(source)
    expect(inspectMarkdown(markdown).markdown).toBe(source)
  })

  it('detects reference definition lines across LF, CRLF, and lone CR while ignoring fenced code', () => {
    expect(hasMarkdownReferenceDefinitionLines('Plain text')).toBe(false)
    expect(hasMarkdownReferenceDefinitionLines('```\n[docs]: /guide\n```')).toBe(false)
    expect(hasMarkdownReferenceDefinitionLines('See [docs]\n\n[docs]: /guide')).toBe(true)
    expect(hasMarkdownReferenceDefinitionLines('See [docs]\r\n\r\n[docs]: /guide')).toBe(true)
    expect(hasMarkdownReferenceDefinitionLines('See [docs]\r\r[docs]: /guide')).toBe(true)
  })
})
