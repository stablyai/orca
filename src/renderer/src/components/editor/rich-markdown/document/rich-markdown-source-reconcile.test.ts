import { Editor } from '@tiptap/core'
import { describe, expect, it, vi } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from './rich-markdown-source-reconcile'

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
    ['gain an item', '\n\n', ['- b\n', '- b\n- new\n'], '* a\n* b\n* new\n\n- c\n- d']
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

  it('skips roundTrip on verbatim unchanged edits and canonical single-trailing-newline fast path', () => {
    const roundTrip = vi.fn(() => 'should-not-be-called')

    expect(
      reconcileSerializedMarkdown({
        originalSource: '_word_\n',
        baseCanonical: '*word*',
        edited: '*word*',
        roundTrip
      })
    ).toBe('_word_\n')

    expect(
      reconcileSerializedMarkdown({
        originalSource: '# Title\n\n*word*\n',
        baseCanonical: '# Title\n\n*word*',
        edited: '# Title!\n\n*word*',
        roundTrip
      })
    ).toBe('# Title!\n\n*word*\n')

    expect(roundTrip).not.toHaveBeenCalled()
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
        roundTrip: () => 'mismatched'
      })
    ).toBe('*a* b')
  })

  it('bounds execution on adversarial repetitive replacements while preserving small edits', () => {
    const repetitive = 'ab'.repeat(24_500)
    const editIndex = Math.floor(repetitive.length / 2)
    const smallEdit = `${repetitive.slice(0, editIndex)}X${repetitive.slice(editIndex + 1)}`

    expect(
      reconcileSerializedMarkdown({
        originalSource: `_${repetitive.slice(1)}`,
        baseCanonical: repetitive,
        edited: smallEdit,
        roundTrip: (md) => `a${md.slice(1)}`
      })
    ).toBe(`_${smallEdit.slice(1)}`)

    let now = 0
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10
      return now
    })
    try {
      const replaced = 'cd'.repeat(24_500)
      const reconciled = reconcileSerializedMarkdown({
        originalSource: `_${repetitive.slice(1)}`,
        baseCanonical: repetitive,
        edited: replaced,
        roundTrip: (md) => md
      })
      expect(reconciled).toBe(replaced)
      expect(dateNow.mock.calls.length).toBeLessThan(20)
    } finally {
      dateNow.mockRestore()
    }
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
})
