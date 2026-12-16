import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from './rich-markdown-source-reconcile'
import { compactCanonicalTableRows, hasPaddedTableRows } from './rich-markdown-table-source-style'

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

  it('leaves table-like lines inside fenced code alone', () => {
    const fenced = '```\n| a  | b  |\n| -- | -- |\n```\n\n| x  | y |\n| ----- | --- |\n'
    expect(compactCanonicalTableRows(fenced)).toBe(
      '```\n| a  | b  |\n| -- | -- |\n```\n\n| x | y |\n| --- | --- |\n'
    )
    expect(hasPaddedTableRows('```\n| a  | b |\n|---|---|\n```\n')).toBe(false)
  })
})
