import type { Nodes, Table } from 'mdast'
import type { ReactNode } from 'react'
import { ScrollView, View } from 'react-native'
import { botItemReferenceNumber } from '../../../../../src/shared/bots/bot-item-references'
import { detectFilePathSegments, isFilePathCodeSpan } from '../links/markdown-file-path-detection'
import { mobileMathMeasureText } from '../math/mobile-markdown-math-nodes'
import { renderInline } from '../parsing/mobile-markdown-inline'
import { plainText } from '../parsing/mobile-markdown-plain-text'
import { DEFAULT_MARKDOWN_TONE, scaledMarkdownText } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import {
  mobileMarkdownTableColumnWidths,
  TABLE_MEASURED_TEXT_SIZE
} from './mobile-markdown-table-columns'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'

/** What a cell draws, with each formula as wide as it typesets rather than as its TeX. */
function cellText(node: Nodes): string {
  if (node.type === 'inlineMath') {
    return mobileMathMeasureText(node.value)
  }
  return 'children' in node ? node.children.map(cellText).join('') : plainText(node)
}

// A selectable cell Text swallows a nested link's tap on Android, so cells with links draw unselectable.
function cellHasTappableLink(node: Nodes, ctx: MarkdownBlockContext): boolean {
  if (node.type === 'link') {
    return ctx.onOpenItem !== undefined || botItemReferenceNumber(node.url) === null
  }
  if (node.type === 'image') {
    return true
  }
  if (ctx.onOpenFile && !ctx.filePathsLinkedInTree) {
    if (node.type === 'inlineCode' && isFilePathCodeSpan(node.value)) {
      return true
    }
    if (
      node.type === 'text' &&
      detectFilePathSegments(node.value).some((segment) => segment.type === 'file')
    ) {
      return true
    }
  }
  return 'children' in node ? node.children.some((child) => cellHasTappableLink(child, ctx)) : false
}

export function renderTable(node: Table, key: number, ctx: MarkdownBlockContext): ReactNode {
  const { styles } = ctx
  const rows = node.children.map((row) => row.children)
  // Rows lay out independently, so a shared width per column is what lines them up.
  const columnWidths = mobileMarkdownTableColumnWidths(
    rows.map((cells) => cells.map(cellText)),
    (ctx.textScale * styles.tableCell.fontSize) / TABLE_MEASURED_TEXT_SIZE
  )
  // A table keeps its own dark surface, so its spans keep the default palette.
  const cellCtx = { ...ctx, tone: DEFAULT_MARKDOWN_TONE }
  return (
    <ScrollView
      key={key}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.tableScroll}
    >
      <View style={styles.table}>
        {rows.map((cells, rowIndex) => (
          <View key={rowIndex} style={styles.tableRow}>
            {columnWidths.map((width, cellIndex) => {
              const cell = cells[cellIndex]
              const selectable = cell === undefined || !cellHasTappableLink(cell, cellCtx)
              return (
                <MarkdownText
                  key={cellIndex}
                  selectable={selectable}
                  style={[
                    styles.tableCell,
                    rowIndex === 0 ? styles.tableHeader : null,
                    scaledMarkdownText(styles.tableCell, ctx.textScale, ctx.lineSpacing),
                    ctx.fontFamily ? { fontFamily: ctx.fontFamily } : null,
                    { width, textAlign: node.align?.[cellIndex] ?? 'left' }
                  ]}
                >
                  {renderInline(cell?.children ?? [], cellCtx)}
                </MarkdownText>
              )
            })}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}
