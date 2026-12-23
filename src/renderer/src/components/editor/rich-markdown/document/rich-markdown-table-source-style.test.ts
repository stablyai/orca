import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from './rich-markdown-source-reconcile'

function realRoundTrip(markdown: string): string {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

// Mirrors a rich-editor save: the source is parsed, edited in place, and reconciled on save.
function saveAfterEdit(source: string, edit: (markdown: string) => string): string {
  const baseCanonical = realRoundTrip(source)
  const edited = realRoundTrip(edit(source))
  const reconciled = reconcileSerializedMarkdown({
    originalSource: source,
    baseCanonical,
    edited,
    roundTrip: realRoundTrip
  })
  expect(realRoundTrip(reconciled)).toBe(edited)
  return reconciled
}

const COMPACT_TABLE = [
  '# Stock',
  '',
  '| Name | Qty |',
  '| --- | --- |',
  '| apple | 1 |',
  '| kiwi | 2 |',
  '',
  '* tail',
  ''
].join('\n')

describe('rich markdown table source style', () => {
  it('keeps compact table spacing when a cell gets longer', () => {
    expect(saveAfterEdit(COMPACT_TABLE, (md) => md.replace('| 1 |', '| 12 |'))).toBe(
      COMPACT_TABLE.replace('| apple | 1 |', '| apple | 12 |')
    )
  })

  it('changes only the edited row when a cell widens its column', () => {
    expect(saveAfterEdit(COMPACT_TABLE, (md) => md.replace('apple', 'pineapples'))).toBe(
      COMPACT_TABLE.replace('| apple | 1 |', '| pineapples | 1 |')
    )
  })

  it('writes an added row in the compact style of its table', () => {
    expect(
      saveAfterEdit(COMPACT_TABLE, (md) => md.replace('| kiwi | 2 |', '| kiwi | 2 |\n| fig | 3 |'))
    ).toBe(COMPACT_TABLE.replace('| kiwi | 2 |', '| kiwi | 2 |\n| fig | 3 |'))
  })

  it('keeps aligned source tables aligned', () => {
    const aligned = [
      '# Stock',
      '',
      '| Name  | Qty |',
      '|-------|-----|',
      '| apple | 1   |',
      '| kiwi  | 2   |',
      '',
      '* tail',
      ''
    ].join('\n')
    expect(saveAfterEdit(aligned, (md) => md.replace('| 1   |', '| 12  |'))).toBe(
      aligned.replace('| apple | 1   |', '| apple | 12  |')
    )
  })

  it('decides padded or compact for each table', () => {
    const compact = '| Name | Qty |\n| --- | --- |\n| apple | 1 |\n| kiwi | 2 |'
    const aligned = '| Fruit | Qty |\n|-------|-----|\n| fig   | 3   |\n| lime  | 4   |'
    const source = `${compact}\n\n* text\n\n${aligned}\n`
    expect(
      saveAfterEdit(source, (md) => md.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
    ).toBe(source.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
  })

  it('keeps a compact table compact when its header changes or another table is removed', () => {
    expect(saveAfterEdit(COMPACT_TABLE, (md) => md.replace('Name', 'Fruit name'))).toBe(
      COMPACT_TABLE.replace('Name', 'Fruit name')
    )
    const aligned = '| Fruit | Qty |\n|-------|-----|\n| fig   | 3   |\n\n'
    expect(
      saveAfterEdit(`${aligned}${COMPACT_TABLE}`, (md) =>
        md.replace(aligned, '').replace('apple', 'pineapples')
      )
    ).toBe(COMPACT_TABLE.replace('apple', 'pineapples'))
  })

  it('treats a blank cell written with two spaces as compact', () => {
    const source = COMPACT_TABLE.replace('| kiwi | 2 |', '| kiwi |  |')
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pineapples'))).toBe(
      source.replace('apple', 'pineapples')
    )
  })

  it('leaves table-like lines inside fenced code alone', () => {
    const fence = '```\n| a  | b  |\n| -- | -- |\n```'
    const source = `${fence}\n\n${COMPACT_TABLE}`
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pineapples'))).toBe(
      source.replace('apple', 'pineapples')
    )
  })
})
