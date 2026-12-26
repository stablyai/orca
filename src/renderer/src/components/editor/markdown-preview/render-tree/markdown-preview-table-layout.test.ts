import type { Element, Root, Text } from 'hast'
import { describe, expect, it } from 'vitest'
import { splitMarkdownPreviewTable } from './markdown-preview-table-chunks'
import {
  MARKDOWN_PREVIEW_COLUMN_MAX_CH,
  MARKDOWN_PREVIEW_COLUMN_MIN_CH,
  assignMarkdownPreviewTableKeys,
  layoutMarkdownPreviewTableColumns,
  markdownPreviewColumnSize,
  markdownPreviewTableColumnWidths,
  markdownPreviewTableSize,
  markdownPreviewTableWidthKey,
  resizeMarkdownPreviewColumn
} from './markdown-preview-table-layout'

function text(value: string): Text {
  return { type: 'text', value }
}

function cell(tagName: 'th' | 'td', value: string, line: number): Element {
  return {
    type: 'element',
    tagName,
    properties: {},
    children: [text(value)],
    position: {
      start: { line, column: 1, offset: 0 },
      end: { line, column: 2, offset: 1 }
    }
  }
}

function row(tagName: 'th' | 'td', values: string[], line: number): Element {
  return {
    type: 'element',
    tagName: 'tr',
    properties: {},
    position: {
      start: { line, column: 1, offset: 0 },
      end: { line, column: 2, offset: 1 }
    },
    children: values.map((value) => cell(tagName, value, line))
  }
}

describe('markdown preview table columns', () => {
  it('keeps short columns narrow and caps long prose', () => {
    const widths = layoutMarkdownPreviewTableColumns([
      ['顺位', '1', '2'],
      ['代号', 'L88', 'L91'],
      [
        '标题',
        'Subtracted Kramers-Kronig Dispersion Sum Rules for Rotating Kerr Black Holes and a much longer English title that should wrap'
      ],
      ['评级', 'S', 'A'],
      ['投稿时间', '立即投', '立即投'],
      ['投稿时间理由', 'IOP 通道空闲且避开 L08 的 PRD 同刊锁，已 5/5 过关，立即可发稿']
    ])

    expect(widths[0]).toBe(MARKDOWN_PREVIEW_COLUMN_MIN_CH)
    expect(widths[3]).toBe(MARKDOWN_PREVIEW_COLUMN_MIN_CH)
    expect(widths[2]).toBe(MARKDOWN_PREVIEW_COLUMN_MAX_CH)
    expect(widths[5]).toBeGreaterThan(widths[4])
    expect(widths.reduce((total, width) => total + width, 0)).toBeGreaterThan(80)
  })

  it('counts a CJK header as wider than the same number of latin letters', () => {
    const [wide, narrow] = layoutMarkdownPreviewTableColumns([['中文中文中文中文'], ['abcdefgh']])
    expect(wide).toBeGreaterThan(narrow)
  })

  it('counts supplementary CJK ideographs (U+20000+) at the same width as BMP ideographs', () => {
    const bmp = '中'.repeat(16)
    const sip = '\u{20000}'.repeat(16)
    const [bmpWidth, sipWidth] = layoutMarkdownPreviewTableColumns([[bmp], [sip]])
    expect(sipWidth).toBe(bmpWidth)
  })

  it('keys table width overrides by file scope and line rather than measured cell widths', () => {
    const tableA: Element = {
      type: 'element',
      tagName: 'table',
      properties: { dataPreviewTableKey: '12', dataPreviewColumnWidths: '6 20' },
      children: []
    }
    const tableB: Element = {
      type: 'element',
      tagName: 'table',
      properties: { dataPreviewTableKey: '12', dataPreviewColumnWidths: '6 42' },
      children: []
    }
    expect(markdownPreviewTableWidthKey(tableA, 'host-a:/docs/a.md')).toBe(
      markdownPreviewTableWidthKey(tableB, 'host-a:/docs/a.md')
    )
    expect(markdownPreviewTableWidthKey(tableA, 'host-a:/docs/a.md')).not.toBe(
      markdownPreviewTableWidthKey(tableA, 'host-b:/docs/a.md')
    )
  })

  it('includes cell padding in the column and table sizes', () => {
    expect(markdownPreviewColumnSize(6)).toBe('calc(6ch + 30px)')
    expect(markdownPreviewTableSize([6, 42])).toBe('calc(48ch + 60px)')
  })

  it('clamps a dragged column', () => {
    expect(resizeMarkdownPreviewColumn([80, 200], 0, 20)).toEqual([48, 200])
    expect(resizeMarkdownPreviewColumn([80, 200], 1, 2000)).toEqual([80, 960])
  })

  it('shares content widths across split tables and leaves a small table untouched', () => {
    const title = 'Rotating Kerr black hole projection criteria for this row. '.repeat(3)
    const rows = Array.from({ length: 400 }, (_, index) => row('td', ['A', title], index + 3))
    const table: Element = {
      type: 'element',
      tagName: 'table',
      properties: {},
      position: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 402, column: 1, offset: 1 }
      },
      children: [
        {
          type: 'element',
          tagName: 'thead',
          properties: {},
          children: [row('th', ['代号', '标题'], 1)]
        },
        { type: 'element', tagName: 'tbody', properties: {}, children: rows }
      ]
    }
    const chunks = splitMarkdownPreviewTable(table)
    expect(chunks.length).toBeGreaterThan(1)
    const tables = chunks.filter(
      (node): node is Element => node.type === 'element' && node.tagName === 'table'
    )
    const widths = tables.map((chunk) => chunk.properties.dataPreviewColumnWidths)
    expect(new Set(widths).size).toBe(1)
    expect(tables.every((chunk) => chunk.properties.dataPreviewTableKey === '1')).toBe(true)
    const [code, heading] = String(widths[0]).split(' ').map(Number)
    expect(heading).toBeGreaterThan(code)
    expect(String(tables[0].properties.style)).not.toContain('min-width: 100%')
    expect(String(tables[0].properties.style)).toContain('calc(')
    expect(String(tables[0].properties.style)).not.toBe('table-layout: fixed; width: 100%')

    const small = splitMarkdownPreviewTable({
      type: 'element',
      tagName: 'table',
      properties: {},
      children: [
        {
          type: 'element',
          tagName: 'thead',
          properties: {},
          children: [row('th', ['a', 'b'], 1)]
        },
        {
          type: 'element',
          tagName: 'tbody',
          properties: {},
          children: [row('td', ['x', 'y'], 2)]
        }
      ]
    })
    expect(small).toHaveLength(1)
    expect(small[0]).toMatchObject({ properties: {} })
  })

  it('reads stored widths before measuring a continuation chunk', () => {
    const table: Element = {
      type: 'element',
      tagName: 'table',
      properties: { dataPreviewColumnWidths: '6 42' },
      children: [
        {
          type: 'element',
          tagName: 'tbody',
          properties: {},
          children: [row('td', ['A', 'B'], 1)]
        }
      ]
    }
    expect(markdownPreviewTableColumnWidths(table)).toEqual([6, 42])
  })

  it('preserves table identity when preceding text shifts start lines and keeps chunks aligned', () => {
    const buildTree = (startLine: number): Root => ({
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'table',
          properties: {},
          position: {
            start: { line: startLine, column: 1, offset: 0 },
            end: { line: startLine + 401, column: 1, offset: 1 }
          },
          children: [
            {
              type: 'element',
              tagName: 'thead',
              properties: {},
              children: [row('th', ['代号', '标题'], startLine)]
            },
            {
              type: 'element',
              tagName: 'tbody',
              properties: {},
              children: Array.from({ length: 400 }, (_, index) =>
                row('td', ['A', 'Row content '.repeat(12)], startLine + index + 2)
              )
            }
          ]
        },
        {
          type: 'element',
          tagName: 'table',
          properties: {},
          position: {
            start: { line: startLine + 405, column: 1, offset: 0 },
            end: { line: startLine + 407, column: 1, offset: 1 }
          },
          children: [
            {
              type: 'element',
              tagName: 'thead',
              properties: {},
              children: [row('th', ['k', 'v'], startLine + 405)]
            },
            {
              type: 'element',
              tagName: 'tbody',
              properties: {},
              children: [row('td', ['1', '2'], startLine + 407)]
            }
          ]
        }
      ]
    })

    const before = buildTree(12)
    assignMarkdownPreviewTableKeys(before)
    const beforeChunks = before.children.flatMap(splitMarkdownPreviewTable)
    const beforeTables = beforeChunks.filter(
      (node): node is Element => node.type === 'element' && node.tagName === 'table'
    )

    const after = buildTree(28)
    assignMarkdownPreviewTableKeys(after)
    const afterChunks = after.children.flatMap(splitMarkdownPreviewTable)
    const afterTables = afterChunks.filter(
      (node): node is Element => node.type === 'element' && node.tagName === 'table'
    )

    expect(beforeTables.length).toBeGreaterThan(2)
    expect(markdownPreviewTableWidthKey(beforeTables[0], 'host:/doc.md')).toBe(
      'host:/doc.md:table-0'
    )
    expect(markdownPreviewTableWidthKey(beforeTables[1], 'host:/doc.md')).toBe(
      'host:/doc.md:table-0'
    )
    expect(markdownPreviewTableWidthKey(afterTables[0], 'host:/doc.md')).toBe(
      'host:/doc.md:table-0'
    )
    expect(markdownPreviewTableWidthKey(afterTables.at(-1), 'host:/doc.md')).toBe(
      'host:/doc.md:table-1'
    )
  })
})
