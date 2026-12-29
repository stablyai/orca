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
  it('decides padded or compact for each table', () => {
    const compact = '| Name | Qty |\n| --- | --- |\n| apple | 1 |\n| kiwi | 2 |'
    const aligned = '| Fruit | Qty |\n|-------|-----|\n| fig   | 3   |\n| lime  | 4   |'
    const source = `${compact}\n\n* text\n\n${aligned}\n`
    expect(
      saveAfterEdit(source, (md) => md.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
    ).toBe(source.replace('apple', 'pineapples').replace('| 3   |', '| 30  |'))
  })

  it('leaves table-like lines inside fenced code alone', () => {
    const fence = '```\n| a  | b  |\n| -- | -- |\n```'
    const source = `${fence}\n\n${COMPACT_TABLE}`
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pineapples'))).toBe(
      source.replace('apple', 'pineapples')
    )
  })

  it('keeps compact tables without leading pipes compact', () => {
    const table = ['Name | Qty', '--- | ---', 'apple | 1', 'kiwi | 2'].join('\n')
    const source = `${table}\n\n${table.replace('apple', 'fig')}\n\n\`\`\`\na | b\n\`\`\`\n`
    expect(saveAfterEdit(source, (md) => md.replace('apple', 'pine'))).toBe(
      source.replace('apple', 'pine')
    )
  })

  it('keeps tables without spaces around their pipes as they are', () => {
    const table = '|Name|Qty|\n|---|--:|\n|apple|1|\n|kiwi||'
    const source = `${table}\n\n* text\n\n${table.replace('Name', 'Fruit')}\n`
    expect(
      saveAfterEdit(source, (md) => md.replace('|apple|1|', '|pineapples|1|\n|a\\|b|2|'))
    ).toBe(source.replace('|apple|1|', '|pineapples|1|\n|a\\|b|2|'))
  })

  it('keeps a new row of a table without spaces inside its list item', () => {
    const source = '- item\n\n  |A|B|\n  |---|---|\n  |save|w|\n  |load|r|\n'
    expect(saveAfterEdit(source, (md) => md.replace('  |load', '  |||\n  |load'))).toBe(
      source.replace('  |load', '  |||\n  |load')
    )
  })
})
