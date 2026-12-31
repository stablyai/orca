import type { Nodes, Table, TableCell } from 'mdast'
import type { ReactNode } from 'react'
import { View, type StyleProp, type TextStyle } from 'react-native'
import { mobileMathMeasureText } from '../math/mobile-markdown-math-nodes'
import { DEFAULT_MARKDOWN_TONE, scaledMarkdownText } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import { renderInline } from '../parsing/mobile-markdown-inline'
import { plainText } from '../parsing/mobile-markdown-plain-text'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'
import { renderImageParagraph } from './mobile-markdown-image-paragraph'
import { mobileMarkdownParagraphImages } from './mobile-markdown-image-placement'
import { MobileMarkdownTable } from './MobileMarkdownEdgeFadeScroll'
import {
  mobileMarkdownTableColumnWidths,
  TABLE_MEASURED_TEXT_SIZE
} from './mobile-markdown-table-columns'

/** What a cell draws, with each formula as wide as it typesets rather than as its TeX. */
function cellText(node: Nodes): string {
  if (node.type === 'inlineMath') {
    return mobileMathMeasureText(node.value)
  }
  return 'children' in node ? node.children.map(cellText).join('') : plainText(node)
}

// Two comparison shots fit side by side on a phone, even with short or empty alt text.
const IMAGE_COLUMN_MIN_WIDTH = 144

export function renderTable(
  node: Table,
  key: number,
  ctx: MarkdownBlockContext,
  depth: number
): ReactNode {
  const { styles } = ctx
  const cellCtx = { ...ctx, tone: DEFAULT_MARKDOWN_TONE }
  const textStyle = (row: number, column: number): StyleProp<TextStyle> => [
    styles.tableCellText,
    row === 0 ? styles.tableHeaderText : null,
    scaledMarkdownText(
      row === 0 ? styles.tableHeaderText : styles.tableCellText,
      ctx.textScale,
      ctx.lineSpacing
    ),
    ctx.fontFamily ? { fontFamily: ctx.fontFamily } : null,
    { textAlign: node.align?.[column] ?? 'left' }
  ]
  const rows = node.children.map((row) => row.children)
  const columnWidths = mobileMarkdownTableColumnWidths(
    rows.map((cells) => cells.map(cellText)),
    (ctx.textScale * styles.tableCellText.fontSize) / TABLE_MEASURED_TEXT_SIZE
  )
  // Only widen a column if the surface accepts an image. Declined images stay inline links.
  const imageCells = new Map<TableCell, ReactNode>()
  for (const [row, cells] of rows.entries()) {
    for (const [column, cell] of cells.entries()) {
      if (
        !cell.children.some(
          (child) => child.type === 'image' || (ctx.documentImages && child.type === 'link')
        )
      ) {
        continue
      }
      const images = mobileMarkdownParagraphImages(cell, depth)
      const content = renderImageParagraph(cell.children, images, column, cellCtx, {
        style: textStyle(row, column),
        selectable: true
      })
      if (content) {
        imageCells.set(cell, content)
        columnWidths[column] = Math.max(columnWidths[column] ?? 0, IMAGE_COLUMN_MIN_WIDTH)
      }
    }
  }
  return (
    <MobileMarkdownTable key={key} styles={styles}>
      <View style={styles.table}>
        {rows.map((cells, rowIndex) => (
          <View
            key={rowIndex}
            ref={ctx.blockRef?.(node.children[rowIndex]!)}
            style={styles.tableRow}
          >
            {columnWidths.map((width, cellIndex) => {
              const cell = cells[cellIndex]
              const content = cell && imageCells.get(cell)
              const frame = [
                styles.tableCell,
                rowIndex === 0 ? styles.tableHeader : null,
                cellIndex === columnWidths.length - 1 ? styles.tableCellLastColumn : null,
                rowIndex === rows.length - 1 ? styles.tableCellLastRow : null,
                { width }
              ]
              return content ? (
                <View key={cellIndex} style={frame}>
                  {content}
                </View>
              ) : (
                <MarkdownText
                  key={cellIndex}
                  selectable
                  style={[frame, textStyle(rowIndex, cellIndex)]}
                >
                  {renderInline(cell?.children ?? [], cellCtx)}
                </MarkdownText>
              )
            })}
          </View>
        ))}
      </View>
    </MobileMarkdownTable>
  )
}
