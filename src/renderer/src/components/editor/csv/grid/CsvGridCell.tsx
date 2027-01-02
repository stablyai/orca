import { memo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { ColumnResizeHandle } from '@/components/ui/column-resize-handle'
import {
  CSV_MAX_COLUMN_WIDTH,
  CSV_MIN_COLUMN_WIDTH
} from '@/lib/editor/csv/csv-column-width-limits'
import { CsvCellValue } from './CsvCellValue'
import { csvCellIsSelected, type CsvCellSelection } from './csv-cell-selection'
import type { CsvGridInteraction } from './csv-grid-interaction'

function focusCellInput(node: HTMLTextAreaElement | null): void {
  node?.focus({ preventScroll: true })
}

type CellInteraction = {
  setColumnWidth?: (index: number, width?: number) => void
  onEdit?: CsvGridInteraction['edit']
  editor?: CsvGridInteraction
  onOpenUrl?: (url: string, event: React.MouseEvent<HTMLAnchorElement>) => void
  focusGrid: () => void
}

export const CsvGridRowCells = memo(function CsvGridRowCells({
  gridId,
  row,
  values,
  columns,
  selection,
  editor,
  onEdit,
  onOpenUrl,
  setColumnWidth,
  focusGrid
}: CellInteraction & {
  gridId: string
  row: number
  values: readonly string[] | undefined
  columns: readonly VirtualItem[]
  selection: CsvCellSelection | null
}) {
  const t = useTranslate()
  const loading = values ? '' : t('csv.loadingCell', 'Loading…')
  return columns.map(({ index, key, size }) => (
    <CsvGridCell
      key={key}
      row={row}
      column={index}
      id={`${gridId}-${row}-${index}`}
      value={values?.[index] ?? loading}
      headerWidth={row === 0 ? size : undefined}
      setColumnWidth={setColumnWidth}
      selected={onEdit ? csvCellIsSelected(selection, row, index) : undefined}
      focused={selection?.focus.row === row && selection.focus.column === index}
      editor={editor?.editing?.position.column === index ? editor : undefined}
      onEdit={onEdit}
      onOpenUrl={onOpenUrl}
      focusGrid={focusGrid}
    />
  ))
})

const CsvGridCell = memo(function CsvGridCell({
  value,
  row,
  column,
  id,
  headerWidth,
  setColumnWidth,
  selected,
  focused,
  onEdit,
  editor,
  onOpenUrl,
  focusGrid
}: CellInteraction & {
  value: string
  row: number
  column: number
  id: string
  headerWidth?: number
  selected?: boolean
  focused: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const header = headerWidth !== undefined
  return (
    <div
      id={id}
      role={header ? 'columnheader' : onEdit ? 'gridcell' : 'cell'}
      aria-colindex={column + 2}
      aria-label={header ? value : undefined}
      aria-selected={selected}
      data-active={focused}
      data-csv-row={row}
      data-csv-column={column}
      className={
        header
          ? 'relative flex min-w-0 items-center border-b border-r border-border/60 font-medium text-foreground aria-selected:bg-accent data-[active=true]:ring-1 data-[active=true]:ring-inset data-[active=true]:ring-ring'
          : 'flex min-w-0 items-center overflow-hidden border-b border-r border-border/40 text-foreground aria-selected:bg-accent data-[active=true]:ring-1 data-[active=true]:ring-inset data-[active=true]:ring-ring'
      }
      title={value}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && event.target.closest('a,[role="separator"]')) {
          return
        }
        onEdit?.(row, column)
      }}
    >
      {editor?.editing ? (
        <Textarea
          ref={focusCellInput}
          variant="cell"
          rows={1}
          aria-label={t('csv.editCell', 'Edit row {{row}}, column {{column}}', {
            row: row + 1,
            column: column + 1
          })}
          value={editor.editing.value}
          onChange={(event) => editor.change(event.target.value)}
          onBlur={(event) =>
            runOnFieldLeave(event.currentTarget, () => editor.commit(), editor.onAppSwitch)
          }
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.nativeEvent.isComposing) {
              return
            }
            if (editorShortcutMatches('editor.save', event)) {
              event.preventDefault()
              if (!event.repeat && editor.save()) {
                focusGrid()
              }
            } else if (event.key === 'Escape') {
              event.preventDefault()
              editor.cancel()
              focusGrid()
            } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
              event.preventDefault()
              if (editor.commit()) {
                focusGrid()
              }
            }
          }}
        />
      ) : (
        <div className="flex min-w-0 flex-1 items-center px-2">
          {header ? (
            <span className="truncate">{value}</span>
          ) : (
            <CsvCellValue value={value} onOpenUrl={onOpenUrl} />
          )}
        </div>
      )}
      {header && setColumnWidth ? (
        <ColumnResizeHandle
          column={column + 1}
          width={headerWidth}
          minWidth={CSV_MIN_COLUMN_WIDTH}
          maxWidth={CSV_MAX_COLUMN_WIDTH}
          onResize={(width) => setColumnWidth(column, width)}
          onReset={() => setColumnWidth(column)}
        />
      ) : null}
    </div>
  )
})
