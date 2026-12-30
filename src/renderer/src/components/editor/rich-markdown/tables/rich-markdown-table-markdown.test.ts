// @vitest-environment happy-dom
import { Editor, type JSONContent } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { reconcileSerializedMarkdown } from '../document/rich-markdown-source-reconcile'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'

function createEditor(content: string | JSONContent): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content:
      typeof content === 'string' ? encodeRawMarkdownHtmlForRichEditor(content, codec) : content,
    ...(typeof content === 'string' ? { contentType: 'markdown' } : {})
  })
  normalizeEmptyListItems(editor)
  return editor
}

function serialize(content: string | JSONContent): string {
  const editor = createEditor(content)
  try {
    editor.state.doc.check()
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function tableLines(markdown: string): string[] {
  return markdown.split('\n').filter((line) => line.startsWith('|'))
}

describe('rich markdown bounded table serialization', () => {
  it('bounds sibling and separator padding when one cell is huge without truncating it', () => {
    const longCell = 'a'.repeat(1000)
    const shortRows = Array.from({ length: 30 }, (_, index) => `| ${index + 1} | ok |`)
    const source = `| id | notes |\n| --- | --- |\n| 0 | ${longCell} |\n${shortRows.join('\n')}\n`

    const output = serialize(source)
    const rows = tableLines(output)
    expect(output).toContain(longCell)
    expect(output.length).toBeLessThan(2000)
    expect(rows[0]).toBe('| id  | notes |')
    expect(rows[1]).toBe('| --- | ----- |')
    expect(rows[3]).toBe('| 1   | ok    |')
    const nonOutlierLines = rows.filter((line) => !line.includes(longCell))
    expect(nonOutlierLines).toHaveLength(32)
    expect(Math.max(...nonOutlierLines.map((line) => line.length))).toBeLessThan(30)
    expect(serialize(output)).toBe(output)
  })

  it('keeps compact tables with many rows and one long cell under the reconcile size cap', () => {
    const shortRows = Array.from({ length: 60 }, (_, index) => `| r${index + 1} | short |`)
    const originalSource = `| id | notes |\n| --- | --- |\n${shortRows.join('\n')}\n`
    const longCell = 'x'.repeat(900)
    const editedSource = originalSource.replace('| r1 | short |', `| r1 | ${longCell} |`)

    const baseCanonical = serialize(originalSource)
    const edited = serialize(editedSource)
    expect(edited.length).toBeLessThan(5000)

    const reconciled = reconcileSerializedMarkdown({
      originalSource,
      baseCanonical,
      edited,
      roundTrip: serialize
    })
    expect(reconciled).toBe(editedSource)
  })

  it('keeps tables within the width budget fully aligned, including moderate outliers', () => {
    const notes = 'flaky on retry; see the run-trial preflight logs for the cache-taint note'
    const source = [
      '| id | name | status | notes | k | cost | ms | pass |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      '| 1 | opus | ok | - | 1 | 0.12 | 8400 | yes |',
      `| 2 | sonnet | ok | ${notes} | 3 | 0.04 | 5200 | no |`,
      '| 3 | codex | ok | - | 1 | 0.09 | 7700 | yes |'
    ].join('\n')

    const rows = tableLines(serialize(source))
    expect(rows).toHaveLength(5)
    expect(new Set(rows.map((line) => line.length)).size).toBe(1)
  })

  it('caps uniformly huge columns at 60 without truncating cell text', () => {
    const huge = 'x'.repeat(300)
    const source = `| a | b |\n| --- | --- |\n| ${huge} | short |\n| ${huge} | short |`

    const output = serialize(source)
    const [header, separator, ...body] = tableLines(output)
    expect(header).toBe(`| a${' '.repeat(59)} | b     |`)
    expect(separator).toBe(`| ${'-'.repeat(60)} | ----- |`)
    expect(body).toEqual([`| ${huge} | short |`, `| ${huge} | short |`])
    expect(serialize(output)).toBe(output)
  })

  it('counts alignment colons toward separator width and preserves compact aligned delimiters', () => {
    const alignedSource = '| longer left cell | mid | n |\n| :--- | :---: | ---: |\n| a | b | 42 |'
    const [header, separator, body] = tableLines(serialize(alignedSource))
    expect(separator).toBe('| :--------------- | :-: | --: |')
    expect(separator.length).toBe(header.length)
    expect(body.length).toBe(header.length)

    const before = createEditor(alignedSource)
    const after = createEditor(before.getMarkdown())
    try {
      expect(after.getJSON()).toEqual(before.getJSON())
      expect(after.getMarkdown()).toBe(before.getMarkdown())
    } finally {
      before.destroy()
      after.destroy()
    }

    const compactAligned = '| a | b | c |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n'
    const editedCompact = compactAligned.replace('| 1 | 2 | 3 |', '| 1 | 222222 | 3 |')
    expect(
      reconcileSerializedMarkdown({
        originalSource: compactAligned,
        baseCanonical: serialize(compactAligned),
        edited: serialize(editedCompact),
        roundTrip: serialize
      })
    ).toBe(editedCompact)
  })

  it('preserves breaks, escaped pipes, raw-source atoms, checkboxes, headerless tables, and CJK across round-trips', () => {
    const complexSource = [
      '| Kind | Content |',
      '| --- | --- |',
      '| [x] break | **first**<br>second |',
      '| [ ] pipe | escaped \\| pipe and `x \\| y` and [x \\| y](https://example.com) |',
      '| slash | backslash \\\\ before \\| pipe |',
      '| atom | [[notes/spec|Spec]] and <span title="a|b">ok</span> |',
      `| cjk | ${'日本語テスト🚀'.repeat(25)} |`
    ].join('\n')

    const before = createEditor(complexSource)
    const once = before.getMarkdown()
    const after = createEditor(once)
    try {
      expect(once).toContain('**first**<br>second')
      expect(once).toContain('[[notes/spec|Spec]]')
      expect(once).toContain('<span title="a|b">ok</span>')
      expect(once).toContain('日本語テスト🚀'.repeat(25))
      expect(after.getJSON()).toEqual(before.getJSON())
      expect(after.getMarkdown()).toBe(once)
    } finally {
      before.destroy()
      after.destroy()
    }

    const headerlessMultiBlock: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'first' }] },
                    { type: 'paragraph', content: [{ type: 'text', text: 'second' }] }
                  ]
                },
                {
                  type: 'tableCell',
                  content: [
                    {
                      type: 'paragraph',
                      content: [{ type: 'text', text: 'one \\| two', marks: [{ type: 'code' }] }]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const headerlessMd = serialize(headerlessMultiBlock)
    expect(headerlessMd).toContain('first<br>second')
    expect(serialize(headerlessMd)).toBe(headerlessMd)
    const reopenedHeaderless = createEditor(headerlessMd)
    try {
      expect(reopenedHeaderless.state.doc.textContent).toContain('one \\| two')
    } finally {
      reopenedHeaderless.destroy()
    }
  })
})
