import { useEffect, useState } from 'react'
import { decodeTextWithByteOrderMark } from '#shared/text/byte-order-mark'
import { readRuntimeFileRange } from '@/runtime/files/reads/runtime-file-range-client'
import { useTranslate } from '@/i18n/use-translate'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import { detectCsvDelimiter } from '@/lib/editor/csv/csv-delimiter-detection'
import { CsvFooter, csvChosenDelimiter } from '../CsvViewer'
import { CsvGrid } from '../grid/CsvGrid'
import { markCsvPreviewFailed, type CsvFilePreview } from './csv-file-content'
import type { CsvDelimiterChoice } from '../csv-delimiter-picker'
import { useCsvPagedPreview } from './useCsvPagedPreview'
import { EditorFileLoadErrorView } from '../../loading/EditorFileLoadErrorView'
import { useCsvColumnWidths } from '../grid/columns/useCsvColumnWidths'
import { buildFileViewPreferenceKey } from '@/lib/editor/appearance/file-view-preference-storage'
import { openCsvHttpLink } from '../csv-link-routing'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { formatCsvPreviewError } from '../csv-preview-error-message'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { errorMessage } from '#shared/errors/error-message'

const CSV_SNIFF_PREFIX_BYTES = 64 * 1024
const csvDelimiterCache = new EditorViewStateCache<CsvDelimiterChoice>()

export default function CsvPagedViewer({
  file,
  filePath,
  preferenceKey,
  viewStateKey,
  viewStateOwner,
  onReload
}: {
  file: CsvFilePreview
  filePath: string
  preferenceKey?: string
  viewStateKey: string
  viewStateOwner: EditorTabViewStateOwner
  onReload: () => void
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [sniff, setSniff] = useState<{ delimiter: string; error: string | null } | null>(null)
  const [choice, setChoice] = useState<CsvDelimiterChoice>(
    () => csvDelimiterCache.get(viewStateKey) ?? 'auto'
  )
  useEffect(() => {
    let canceled = false
    setSniff(null)
    void readRuntimeFileRange(
      file.readArgs,
      0,
      Math.min(file.snapshot.size, CSV_SNIFF_PREFIX_BYTES)
    )
      .then((bytes) => {
        if (!canceled) {
          setSniff({
            delimiter: detectCsvDelimiter(filePath, decodeTextWithByteOrderMark(bytes) ?? '', {
              truncated: file.snapshot.size > CSV_SNIFF_PREFIX_BYTES
            }),
            error: null
          })
        }
      })
      .catch((error: unknown) => {
        if (!canceled) {
          markCsvPreviewFailed(file)
          setSniff({
            delimiter: ',',
            error: errorMessage(error)
          })
        }
      })
    return () => {
      canceled = true
    }
  }, [file, filePath])
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border px-3 py-1 text-xs text-muted-foreground">
        {t('csv.readOnlyPreview', 'Large file preview · Read-only')}
      </div>
      {sniff?.error ? (
        <EditorFileLoadErrorView message={sniff.error} onRetry={onReload} />
      ) : sniff ? (
        <CsvPagedTable
          key={csvChosenDelimiter(choice, sniff.delimiter)}
          file={file}
          preferenceKey={preferenceKey}
          delimiter={csvChosenDelimiter(choice, sniff.delimiter)}
          choice={choice}
          detected={sniff.delimiter}
          onChange={(next) => {
            setWithLRU(csvDelimiterCache, viewStateKey, next, undefined, viewStateOwner)
            setChoice(next)
          }}
          onReload={onReload}
          viewStateKey={viewStateKey}
          viewStateOwner={viewStateOwner}
        />
      ) : (
        <div role="status" className="p-4 text-sm text-muted-foreground">
          {t('csv.detectingDelimiter', 'Detecting delimiter…')}
        </div>
      )}
    </div>
  )
}

function CsvPagedTable({
  file,
  preferenceKey,
  delimiter,
  choice,
  detected,
  onChange,
  onReload,
  viewStateKey,
  viewStateOwner
}: {
  file: CsvFilePreview
  preferenceKey?: string
  delimiter: string
  choice: CsvDelimiterChoice
  detected: string
  onChange: (choice: CsvDelimiterChoice) => void
  onReload: () => void
  viewStateKey: string
  viewStateOwner: EditorTabViewStateOwner
}): React.JSX.Element {
  const t = useTranslate()
  const storedKey = JSON.stringify([
    preferenceKey ??
      buildFileViewPreferenceKey({
        worktreeId: file.readArgs.worktreeId ?? '',
        runtimeEnvironmentId: runtimeTargetEnvironmentId(file.readArgs.target),
        externalSshTargetId: file.readArgs.connectionId,
        filePath: file.readArgs.filePath
      }),
    delimiter
  ])
  const { widths, changeWidths } = useCsvColumnWidths(storedKey)
  const preview = useCsvPagedPreview(file, delimiter)
  const rowCount = Math.max(0, (preview.index?.rowCount ?? 0) - 1)
  return (
    <>
      {preview.error !== null ? (
        <EditorFileLoadErrorView
          message={formatCsvPreviewError(preview.error, t)}
          onRetry={onReload}
        />
      ) : preview.index ? (
        <CsvGrid
          header={preview.header}
          columnWidths={widths}
          onColumnWidthsChange={changeWidths}
          rowCount={rowCount}
          columnCount={preview.index.columnCount}
          sampleRows={preview.sample}
          getRow={preview.getRow}
          onVisibleRows={preview.onVisibleRows}
          scrollCacheKey={`${viewStateKey}:${delimiter}`}
          viewStateOwner={viewStateOwner}
          onOpenUrl={(url, event) =>
            openCsvHttpLink(url, event, {
              filePath: file.readArgs.filePath,
              worktreeId: file.readArgs.worktreeId,
              runtimeEnvironmentId: runtimeTargetEnvironmentId(file.readArgs.target),
              connectionId: file.readArgs.connectionId ?? null
            })
          }
        />
      ) : (
        <div
          role="status"
          className="flex flex-1 items-center justify-center text-sm text-muted-foreground"
        >
          {t('csv.indexProgress', 'Indexing CSV… {{percent}}%', {
            percent: Math.floor((preview.progress / file.snapshot.size) * 100)
          })}
        </div>
      )}
      <CsvFooter
        rowCount={rowCount}
        columnCount={preview.index?.columnCount ?? 0}
        delimiterChoice={choice}
        detectedDelimiter={detected}
        onDelimiterChange={onChange}
      />
    </>
  )
}
