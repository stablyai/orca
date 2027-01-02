import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'

function createEditor(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  return editor
}

function realRoundTrip(markdown: string): string {
  const editor = createEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function fakeCanonicalize(md: string): string {
  return md
    .split('\n')
    .map((line) => line.replace(/^(\s*)\* /, '$1- '))
    .join('\n')
    .replace(/__([^_]+)__/g, '**$1**')
    .replace(/_([^_]+)_/g, '*$1*')
}

describe('reconcileSerializedMarkdown', () => {
  it.each([
    [
      'edit inside _italic_ word (end)',
      'Hello _world_ and __bold__.\n',
      'Hello *world* and **bold**.',
      'Hello *worlds* and **bold**.',
      'Hello _worlds_ and __bold__.\n'
    ],
    [
      'edit inside _italic_ word (start)',
      'Hello _world_ and __bold__.\n',
      'Hello *world* and **bold**.',
      'Hello *my world* and **bold**.',
      'Hello _my world_ and __bold__.\n'
    ],
    [
      'edit immediately after _italic_',
      'This is _italic_ text here.',
      'This is *italic* text here.',
      'This is *italic* updated text here.',
      'This is _italic_ updated text here.'
    ],
    [
      'remove italic mark while keeping sibling _italic_',
      'Keep _this_ and _world_!',
      'Keep *this* and *world*!',
      'Keep *this* and world!',
      'Keep _this_ and world!'
    ],
    [
      'Setext heading preserved when editing heading text',
      'My Title\n========\n\nBody text.\n',
      '# My Title\n\nBody text.',
      '# My New Title\n\nBody text.',
      'My New Title\n========\n\nBody text.\n'
    ],
    [
      'reference link preserved when editing same paragraph',
      'See [the docs][docs] for details.\n\n[docs]: https://example.com\n',
      'See [the docs](https://example.com) for details.',
      'See [the docs](https://example.com) for more details.',
      'See [the docs][docs] for more details.\n\n[docs]: https://example.com\n'
    ],
    [
      'reference link preserved when editing link label',
      'See [the docs][docs] for details.\n\n[docs]: https://example.com\n',
      'See [the docs](https://example.com) for details.',
      'See [the new docs](https://example.com) for details.',
      'See [the new docs][docs] for details.\n\n[docs]: https://example.com\n'
    ],
    [
      'hard-wrapped paragraph edited inline',
      'This is a long paragraph that was\nhard-wrapped across two lines in\nthe original markdown source.\n',
      'This is a long paragraph that was hard-wrapped across two lines in the original markdown source.',
      'This is a long paragraph that was hard-wrapped across three lines in the original markdown source.',
      'This is a long paragraph that was\nhard-wrapped across three lines in\nthe original markdown source.\n'
    ],
    [
      'paragraph split inside noncanonical paragraph',
      'First _sentence_ here. Second __sentence__ here.\n',
      'First *sentence* here. Second **sentence** here.',
      'First *sentence* here.\n\nSecond **sentence** here.',
      'First _sentence_ here.\n\nSecond __sentence__ here.\n'
    ],
    [
      'duplicate identical lines in asterisk list',
      '* item\n* item\n* item\n* item\n',
      '- item\n- item\n- item\n- item',
      '- item\n- item edited\n- item\n- item',
      '* item\n* item edited\n* item\n* item\n'
    ],
    [
      'CRLF noncanonical document with EOF edit',
      '# Title\r\n\r\n* alpha _one_\r\n* beta\r\n',
      '# Title\n\n- alpha *one*\n- beta',
      '# Title\n\n- alpha *one*\n- beta updated',
      '# Title\r\n\r\n* alpha _one_\r\n* beta updated\r\n'
    ],
    [
      'multi-byte CJK and emoji sharing UTF-16 high surrogate',
      '🚀 日本語 _テスト_ です。\n\n* 項目 1 👨‍👩‍👧‍👦\n* 項目 2 🇺🇸\n',
      '🚀 日本語 *テスト* です。\n\n- 項目 1 👨‍👩‍👧‍👦\n- 項目 2 🇺🇸',
      '🔥 日本語 *テスト* です。\n\n- 項目 1 👨‍👩‍👧‍👦 更新\n- 項目 2 🇺🇸',
      '🔥 日本語 _テスト_ です。\n\n* 項目 1 👨‍👩‍👧‍👦 更新\n* 項目 2 🇺🇸\n'
    ],
    [
      'EOF append preserves single trailing newline',
      'Hello _world_\n',
      'Hello *world*',
      'Hello *world*!',
      'Hello _world_!\n'
    ]
  ])(
    'preserves noncanonical source style: %s',
    (_label, originalSource, baseCanonical, edited, expected) => {
      const reconciled = reconcileSerializedMarkdown({
        originalSource,
        baseCanonical,
        edited,
        roundTrip: () => edited
      })
      expect(reconciled).toBe(expected)
    }
  )

  it('preserves untouched noncanonical constructs through the real Tiptap round-trip proof', () => {
    const originalSource = [
      'My Title',
      '========',
      '',
      'Intro with _emphasis_ and __strong__ and [the docs][docs].',
      '',
      '* one',
      '* two',
      '* three',
      '',
      '~~~ts',
      'const value = 1',
      '~~~',
      '',
      '[docs]: https://example.com',
      ''
    ].join('\n')

    const baseCanonical = realRoundTrip(originalSource)
    const edited = baseCanonical.replace('Intro with', 'Updated intro with')

    const reconciled = reconcileSerializedMarkdown({
      originalSource,
      baseCanonical,
      edited,
      roundTrip: realRoundTrip
    })

    expect(reconciled).toContain('My Title\n========')
    expect(reconciled).toContain(
      'Updated intro with _emphasis_ and __strong__ and [the docs][docs].'
    )
    expect(reconciled).toContain('* one\n* two\n* three')
    expect(reconciled).toContain('~~~ts\nconst value = 1\n~~~')
    expect(reconciled).toContain('[docs]: https://example.com')
    expect(realRoundTrip(reconciled)).toBe(edited)
  })

  it.each([
    ['become neighbors', '\n\nmid\n\n', ['mid\n\n', ''], '* a\n* b\n\n- c\n- d'],
    ['gain an item', '\n\n', ['- b\n', '- b\n- new\n'], '* a\n* b\n* new\n\n- c\n- d'],
    [
      'have an item edited',
      '\n\n1. x\n2. y\n\n1) z\n2) w\n\n',
      ['3. z', '3. z edited'],
      '* a\n* b\n\n1. x\n2. y\n\n1) z edited\n2) w\n\n- c\n- d'
    ]
  ])('keeps the markers of two lists that %s', (_, gap, [from, to], lists) => {
    const originalSource = `# T\n\n__x__\n\n* a\n* b${gap}- c\n- d\n\nEnd __bold__\n`
    const baseCanonical = realRoundTrip(originalSource)

    expect(
      reconcileSerializedMarkdown({
        originalSource,
        baseCanonical,
        edited: baseCanonical.replace(from, to),
        roundTrip: realRoundTrip
      })
    ).toBe(`# T\n\n__x__\n\n${lists}\n\nEnd __bold__\n`)
  })

  it.each([
    ['a tab', '* a\n\t* b\n', '\t* new\n', '\t* c\n* d'],
    ['four spaces', '- a\n    - b\n', '    - new\n', '    - c\n- d'],
    ['a margin', '  * a\n    * b\n', '    * new\n', '    * c\n  * d'],
    [
      'a margin with wrapped text',
      '  * a\n    a\n    * b\n',
      '    * new\n',
      '    * c\n      c\n  * d'
    ],
    [
      'a margin with a table right below text',
      '  * a\n    | p | q |\n    | --- | --- |\n    * b\n',
      '    * new\n',
      '    * c\n  * d'
    ],
    ['a tab below code', '    ```\n\n- a\n\t- b\n', '\t- new\n', '\t- c\n- d'],
    ['a tab around a fence', '* a\n\n\t```\n\t* x\n\t```\n\n\t* b\n', '\t* new\n', '\t* c\n* d']
  ])('changes nothing else when a list indented by %s gains an item', (_, before, added, after) => {
    const originalSource = `# T\n\n${before}${after}\n\nEnd __bold__\n`
    const baseCanonical = realRoundTrip(originalSource)

    expect(
      reconcileSerializedMarkdown({
        originalSource,
        baseCanonical,
        edited: baseCanonical.replace('  - b\n', '  - b\n  - new\n'),
        roundTrip: realRoundTrip
      })
    ).toBe(`# T\n\n${before}${added}${after}\n\nEnd __bold__\n`)
  })

  it.each(['.', ')'])(
    'keeps nested steps marked %s aligned when their parent is indented',
    (mark) => {
      const originalSource = `1. a\n2. b\n   > q\n   2${mark} c\n   3${mark} d\n3. e`
      const editor = createEditor(originalSource)
      try {
        const baseCanonical = editor.getMarkdown()
        let endOfB = 0
        editor.state.doc.descendants((node, pos) => {
          if (node.isTextblock && node.textContent === 'b') {
            endOfB = pos + node.nodeSize - 1
          }
        })
        editor.commands.setTextSelection(endOfB)
        editor.commands.sinkListItem('listItem')

        expect(
          reconcileSerializedMarkdown({
            originalSource,
            baseCanonical,
            edited: editor.getMarkdown(),
            roundTrip: realRoundTrip
          })
        ).toBe(`1. a\n   1. b\n      > q\n      2${mark} c\n      3${mark} d\n2. e`)
      } finally {
        editor.destroy()
      }
    }
  )

  it.each(['*   ', '-  ', '*\t'])(
    'changes only the item that is nested in a list marked %j',
    (mark) => {
      const originalSource = `${mark}a\n${mark}b\n${mark}c\n`
      const baseCanonical = realRoundTrip(originalSource)

      expect(
        reconcileSerializedMarkdown({
          originalSource,
          baseCanonical,
          edited: baseCanonical.replace('- b', '  - b'),
          roundTrip: realRoundTrip
        })
      ).toBe(originalSource.replace(`${mark}b`, `${mark === '-  ' ? '   ' : '    '}${mark}b`))
    }
  )

  it('leaves the other wrapped items as they are when an item leaves the list', () => {
    const originalSource = '* a\n  a\n* b\n  b\n* c\n  c\n'
    const editor = createEditor(originalSource)
    try {
      const baseCanonical = editor.getMarkdown()
      editor.commands.setTextSelection(10)
      editor.commands.liftListItem('listItem')

      expect(
        reconcileSerializedMarkdown({
          originalSource,
          baseCanonical,
          edited: editor.getMarkdown(),
          roundTrip: realRoundTrip
        })
      ).toBe('* a\n  a\n\nb\nb\n\n* c\n  c\n')
    } finally {
      editor.destroy()
    }
  })

  it('keeps steps under a quote a list when the list around them becomes bullets', () => {
    const originalSource = '1. a\n   > q\n   2. b\n   3. c\n'
    const editor = createEditor(originalSource)
    try {
      const baseCanonical = editor.getMarkdown()
      editor.commands.setTextSelection(3)
      editor.commands.toggleBulletList()

      expect(
        reconcileSerializedMarkdown({
          originalSource,
          baseCanonical,
          edited: editor.getMarkdown(),
          roundTrip: realRoundTrip
        })
      ).toBe('- a\n  > q\n  \n  2. b\n  3. c\n')
    } finally {
      editor.destroy()
    }
  })

  it('keeps a blank line inside fenced code that looks like a nested list in the file', () => {
    const list = '- a\n  2. b\n  3. c\n\n'
    const code = '```\n- a\n\n  2. b\n```'
    const originalSource = `${list}End\n`
    const baseCanonical = realRoundTrip(originalSource)

    expect(
      reconcileSerializedMarkdown({
        originalSource,
        baseCanonical,
        edited: baseCanonical.replace('End', code),
        roundTrip: realRoundTrip
      })
    ).toBe(`${list}${code}\n`)
  })

  it('falls back to canonical with source EOL on size cap, failed roundTrip, or timeout', () => {
    const big = 'line of text\r\n'.repeat(4000)
    expect(
      reconcileSerializedMarkdown({
        originalSource: `${big}_x_\r\n`,
        baseCanonical: `${big.replaceAll('\r\n', '\n')}*x*`,
        edited: `${big.replaceAll('\r\n', '\n')}*x* y`,
        roundTrip: () => 'never'
      })
    ).toBe(`${big}*x* y`)

    expect(
      reconcileSerializedMarkdown({
        originalSource: '_a_\r\n',
        baseCanonical: '*a*',
        edited: '*a* b',
        roundTrip: () => null
      })
    ).toBe('*a* b')

    expect(
      reconcileSerializedMarkdown({
        originalSource: '_a_\r\n',
        baseCanonical: '*a*',
        edited: '*a* b',
        roundTrip: (markdown) => `${markdown} mismatched`
      })
    ).toBe('*a* b')
  })

  it('preserves style across an incremental multi-edit ref chain', () => {
    const originalSource = '# Title\n\n_emphasis_\n\n* item\n'
    const base1 = fakeCanonicalize(originalSource)
    const edited1 = base1.replace('# Title', '# Title A')
    const reconciled1 = reconcileSerializedMarkdown({
      originalSource,
      baseCanonical: base1,
      edited: edited1,
      roundTrip: fakeCanonicalize
    })
    expect(reconciled1).toBe('# Title A\n\n_emphasis_\n\n* item\n')

    const edited2 = edited1.replace('# Title A', '# Title AB')
    const reconciled2 = reconcileSerializedMarkdown({
      originalSource: reconciled1,
      baseCanonical: edited1,
      edited: edited2,
      roundTrip: fakeCanonicalize
    })
    expect(reconciled2).toBe('# Title AB\n\n_emphasis_\n\n* item\n')
  })

  it.each([
    ['short description', ''],
    ['long description past reconciliation limit', `${'Filler paragraph line.\n\n'.repeat(300)}`]
  ])(
    'preserves bracketed text in an indented code block with a multiline link target (%s)',
    (_label, padding) => {
      const originalSource = [
        '    [Page](/route "first',
        '    see [docs] here")',
        '',
        '[docs]: /guide',
        '',
        ...(padding ? [padding.trimEnd(), ''] : []),
        'Edit me'
      ].join('\n')

      const editor = createEditor(originalSource)
      try {
        const codeTexts: string[] = []
        editor.state.doc.descendants((node) => {
          if (node.type.name === 'codeBlock') {
            codeTexts.push(node.textContent)
          }
        })
        expect(codeTexts).toEqual(['[Page](/route "first\nsee [docs] here")'])

        const baseCanonical = editor.getMarkdown().trimEnd()
        const edited = baseCanonical.replace('Edit me', 'Edited')
        const saved = reconcileSerializedMarkdown({
          originalSource,
          baseCanonical,
          edited,
          roundTrip: (markdown) => realRoundTrip(markdown).trimEnd(),
          maxLength: 6_000
        })

        expect(saved).not.toContain('[docs](/guide)')
        expect(saved).toContain('see [docs] here")')
        expect(saved).toContain('Edited')

        const reopened = createEditor(saved)
        try {
          const reopenedCodeTexts: string[] = []
          reopened.state.doc.descendants((node) => {
            if (node.type.name === 'codeBlock') {
              reopenedCodeTexts.push(node.textContent)
            }
          })
          expect(reopenedCodeTexts).toEqual(['[Page](/route "first\nsee [docs] here")'])
        } finally {
          reopened.destroy()
        }
      } finally {
        editor.destroy()
      }
    }
  )

  it.each([
    ['short description', ''],
    ['long description past reconciliation limit', `${'Filler paragraph line.\n\n'.repeat(300)}`]
  ])(
    'preserves bracketed link URL tokens in a list item right after a pipe table (%s)',
    (_label, padding) => {
      const originalSource = [
        '| A | B |',
        '|---|---|',
        '| x | y |',
        '- [Page](https://example.org/users/[id]/view "first',
        '  second")',
        '',
        '[id]: /guide',
        '',
        ...(padding ? [padding.trimEnd(), ''] : []),
        'Edit me'
      ].join('\n')

      const editor = createEditor(originalSource)
      try {
        const hrefs: string[] = []
        editor.state.doc.descendants((node) => {
          for (const mark of node.marks) {
            if (mark.type.name === 'link') {
              hrefs.push(String(mark.attrs.href))
            }
          }
        })
        expect(hrefs).toEqual(['https://example.org/users/[id]/view'])

        const baseCanonical = editor.getMarkdown().trimEnd()
        const edited = baseCanonical.replace('Edit me', 'Edited')
        const saved = reconcileSerializedMarkdown({
          originalSource,
          baseCanonical,
          edited,
          roundTrip: (markdown) => realRoundTrip(markdown).trimEnd(),
          maxLength: 6_000
        })

        expect(saved).not.toContain('[id](/guide)')
        expect(saved).toContain('https://example.org/users/[id]/view')
        expect(saved).toContain('Edited')

        const reopened = createEditor(saved)
        try {
          const reopenedHrefs: string[] = []
          reopened.state.doc.descendants((node) => {
            for (const mark of node.marks) {
              if (mark.type.name === 'link') {
                reopenedHrefs.push(String(mark.attrs.href))
              }
            }
          })
          expect(reopenedHrefs).toEqual(['https://example.org/users/[id]/view'])
        } finally {
          reopened.destroy()
        }
      } finally {
        editor.destroy()
      }
    }
  )
})
