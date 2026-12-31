import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import { detectCsvDelimiter } from '@/lib/editor/csv/csv-delimiter-detection'
import { CsvDelimiterPicker, type CsvDelimiterChoice } from './csv-delimiter-picker'
import { CsvGrid } from './grid/CsvGrid'
import type { ViewerFocusPane } from '../commands/use-viewer-pending-focus'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openCsvHttpLink } from './csv-link-routing'
import { parseCsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import {
  csvInspectionRows,
  csvRowChange,
  csvSourceRow,
  keepCsvRows,
  keepCsvSortOrder,
  type CsvInspectionSort,
  type CsvKeptRows,
  type CsvRowChange
} from './editing/csv-inspection'
import { useCsvTableEditor } from './editing/useCsvTableEditor'
import { CsvTableToolbar } from './editing/CsvTableToolbar'
import { remapCsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'
import { useCsvColumnWidths } from './grid/columns/useCsvColumnWidths'
import { buildFileViewPreferenceKey } from '@/lib/editor/appearance/file-view-preference-storage'
import { formatCsvPreviewError } from './csv-preview-error-message'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type CsvViewState = {
  delimiterChoice: CsvDelimiterChoice
  filter: string
  sort: CsvInspectionSort | null
}

// Preserve CSV filter/sort/delimiter across hidden worktree parking remounts.
const csvViewStateCache = new EditorViewStateCache<CsvViewState>()

export default function CsvViewer({
  content,
  filePath,
  worktreeId,
  runtimeEnvironmentId,
  preferenceKey,
  viewStateKey: viewStateKeyProp,
  onContentChange,
  onSave,
  viewStateOwner,
  isDirty,
  onDirtyStateHint,
  focusPane
}: {
  content: string
  filePath: string
  worktreeId?: string
  runtimeEnvironmentId?: string | null
  preferenceKey?: string
  /** Per-view key so split panes of the same CSV keep independent filter/sort/delimiter state. */
  viewStateKey?: string
  viewStateOwner?: EditorTabViewStateOwner
  isDirty?: boolean
  onDirtyStateHint?: (dirty: boolean) => void
  onContentChange?: (content: string) => void
  onSave?: (content: string) => Promise<boolean>
  focusPane?: ViewerFocusPane | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const languageRevision = useUiLanguageRevision()
  const fileId = viewStateOwner?.fileId
  const viewStateKey =
    viewStateKeyProp ??
    fileId ??
    preferenceKey ??
    buildFileViewPreferenceKey({
      worktreeId: worktreeId ?? '',
      runtimeEnvironmentId,
      filePath
    })
  const [delimiterChoice, setDelimiterChoice] = useState<CsvDelimiterChoice>(
    () => csvViewStateCache.get(viewStateKey)?.delimiterChoice ?? 'auto'
  )
  const detectedDelimiter = useMemo(
    () => detectCsvDelimiter(filePath, content),
    [filePath, content]
  )
  const delimiter = csvChosenDelimiter(delimiterChoice, detectedDelimiter)
  const result = useMemo(() => {
    try {
      return {
        parsed: parseCsvTextDocument(content, delimiter, filePath),
        error: null
      }
    } catch (error) {
      return { parsed: null, error }
    }
  }, [content, delimiter, filePath])
  const [filter, setFilter] = useState(() => csvViewStateCache.get(viewStateKey)?.filter ?? '')
  const [keptRows, setKeptRows] = useState<CsvKeptRows>([])
  const [sort, setSort] = useState<CsvInspectionSort | null>(
    () => csvViewStateCache.get(viewStateKey)?.sort ?? null
  )
  useEffect(() => {
    if (delimiterChoice === 'auto' && filter === '' && sort === null) {
      csvViewStateCache.delete(viewStateKey)
    } else {
      setWithLRU(
        csvViewStateCache,
        viewStateKey,
        { delimiterChoice, filter, sort },
        undefined,
        viewStateOwner
      )
    }
  }, [delimiterChoice, filter, sort, viewStateKey, viewStateOwner])
  const storedKey = JSON.stringify([
    preferenceKey ??
      buildFileViewPreferenceKey({
        worktreeId: worktreeId ?? '',
        runtimeEnvironmentId,
        filePath
      }),
    delimiter
  ])
  const { widths: columnWidths, changeWidths } = useCsvColumnWidths(storedKey)
  const document = result.parsed
  const effectiveSort = sort && sort.column < (document?.columnCount ?? 0) ? sort : null
  const inspectionRows = useMemo(
    () =>
      document
        ? csvInspectionRows(
            document.rows,
            filter,
            effectiveSort,
            intlLocale,
            document.delimiter,
            keptRows,
            document.source
          )
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- sorting collates in the UI language.
    [document, filter, keptRows, effectiveSort, languageRevision, intlLocale]
  )
  const keepChangedRows = (change: CsvRowChange | undefined, changedSource: string): void => {
    if (!document || !change) {
      return
    }
    if (filter) {
      setKeptRows((kept) => keepCsvRows(kept, document.rows.length, change))
    }
    setSort((current) => current && keepCsvSortOrder(current, document, change, changedSource))
  }
  const editor = useCsvTableEditor({
    document,
    viewStateOwner,
    isDirty,
    onDirtyStateHint,
    inspectionRows,
    onContentChange,
    onSave,
    onStructureChange: (mutation, changedSource) => {
      if (delimiterChoice === 'auto') {
        setDelimiterChoice(delimiter === ',' ? 'comma' : delimiter === ';' ? 'semicolon' : 'tab')
      }
      keepChangedRows(csvRowChange(mutation), changedSource)
      const widths = remapCsvColumnWidths(columnWidths, document?.columnCount ?? 0, mutation)
      if (widths !== columnWidths) {
        changeWidths(widths)
      }
      if (
        mutation.kind === 'delete-columns' ||
        mutation.kind === 'insert-column' ||
        mutation.kind === 'move-column'
      ) {
        setSort(null)
      }
      return widths === columnWidths ? undefined : { undo: columnWidths, redo: widths }
    },
    onRowsRestore: keepChangedRows,
    onColumnWidthsRestore: (widths) => {
      changeWidths(widths)
      setSort(null)
    }
  })
  const header = document?.rows[0] ?? []
  const rowCount = inspectionRows?.length ?? Math.max(0, (document?.rows.length ?? 0) - 1)
  const sample = useMemo(() => document?.rows.slice(1, 201) ?? [], [document])
  const getRow = useCallback(
    (index: number) => document?.rows[csvSourceRow(index + 1, inspectionRows)],
    [document, inspectionRows]
  )
  return (
    <div
      ref={editor.setRootRef}
      data-csv-editor={editor.interaction?.ownerId}
      onKeyDown={editor.interaction && editor.historyKeyDown}
      className="flex h-full min-h-0 flex-col"
    >
      {onContentChange && (
        <CsvTableToolbar
          header={header}
          selection={editor.selection}
          getSelectedRows={editor.selectedRows}
          sourceRow={csvSourceRow(editor.selection?.focus.row ?? 0, inspectionRows)}
          sourceRowCount={document?.rows.length ?? 0}
          columnCount={document?.columnCount ?? 0}
          filter={filter}
          sort={effectiveSort}
          saving={editor.saving}
          canEdit={result.parsed !== null}
          canSave={Boolean(onSave)}
          onFilter={(next) => {
            if (editor.interaction?.commit() !== false) {
              setFilter(next)
              setKeptRows([])
            }
          }}
          onSort={(next) => {
            if (editor.interaction?.commit() !== false) {
              setSort(next)
            }
          }}
          onApply={editor.apply}
          onEdit={() =>
            editor.edit(editor.selection?.focus.row ?? 0, editor.selection?.focus.column ?? 0)
          }
          onSave={() => void editor.save()}
          onCopy={() => void editor.copy()}
          onPaste={() => void editor.paste()}
        />
      )}
      {editor.error && (
        <div role="alert" className="border-b border-border px-3 py-2 text-sm text-destructive">
          {editor.error}
        </div>
      )}
      {result.parsed === null ? (
        <div
          role="alert"
          className="flex flex-1 items-center justify-center px-4 text-sm text-muted-foreground"
        >
          {formatCsvPreviewError(result.error, t)}
        </div>
      ) : result.parsed?.rows.length ? (
        <CsvGrid
          key={delimiter}
          header={header}
          rowCount={rowCount}
          columnCount={result.parsed.columnCount}
          interaction={editor.interaction}
          focusPane={focusPane}
          columnWidths={columnWidths}
          onColumnWidthsChange={changeWidths}
          sampleRows={sample}
          getRow={getRow}
          onOpenUrl={(url, event) =>
            openCsvHttpLink(url, event, { filePath, worktreeId, runtimeEnvironmentId })
          }
        />
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {t('auto.components.editor.CsvViewer.a233d55b77', 'Empty file')}
        </div>
      )}
      <CsvFooter
        rowCount={rowCount}
        columnCount={result.parsed?.columnCount ?? 0}
        delimiterChoice={delimiterChoice}
        detectedDelimiter={detectedDelimiter}
        onDelimiterChange={(next) => {
          if (editor.interaction?.commit() !== false) {
            setDelimiterChoice(next)
          }
        }}
      />
    </div>
  )
}

export function csvChosenDelimiter(choice: CsvDelimiterChoice, detected: string): string {
  return choice === 'auto'
    ? detected
    : choice === 'comma'
      ? ','
      : choice === 'semicolon'
        ? ';'
        : '\t'
}

export function CsvFooter({
  rowCount,
  columnCount,
  delimiterChoice,
  detectedDelimiter,
  onDelimiterChange
}: {
  rowCount: number
  columnCount: number
  delimiterChoice: CsvDelimiterChoice
  detectedDelimiter: string
  onDelimiterChange: (choice: CsvDelimiterChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <div className="flex flex-wrap items-center gap-4 border-t border-border/60 px-3 py-1 text-xs text-muted-foreground">
      <span>
        {t('auto.components.editor.CsvViewer.rowCount', '{{formatted}} rows', {
          count: rowCount,
          formatted: rowCount.toLocaleString(intlLocale),
          defaultValue_one: '{{formatted}} row'
        })}
      </span>
      <span>
        {t('auto.components.editor.CsvViewer.columnCount', '{{formatted}} columns', {
          count: columnCount,
          formatted: columnCount.toLocaleString(intlLocale),
          defaultValue_one: '{{formatted}} column'
        })}
      </span>
      <CsvDelimiterPicker
        value={delimiterChoice}
        detectedDelimiter={detectedDelimiter}
        onChange={onDelimiterChange}
      />
    </div>
  )
}
