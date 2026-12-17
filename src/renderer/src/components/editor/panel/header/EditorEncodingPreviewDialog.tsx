import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { fileOwnerUnresolvedMessage } from '@/lib/files/access/file-owner-runtime-target'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import {
  PAGED_REMOTE_FILE_MAX_BYTES,
  readRuntimeFileBytes
} from '@/runtime/files/reads/runtime-paged-file-read'
import { useAppStore } from '@/store/index'
import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import { BINARY_PROBE_BYTES } from '../../../../../../shared/file-preview/binary-buffer'
import { formatFileSize } from '../../../../../../shared/text/format-bytes'
import { formatFileLoadErrorMessage } from '../../loading/file-load-error-copy'

const ENCODING_LABELS = { 'utf-8': 'UTF-8', gbk: 'GBK / GB2312' }
type PreviewEncoding = keyof typeof ENCODING_LABELS

const DECODE_CHUNK_BYTES = 512 * 1024
const PAGE_CHARS = 100_000

async function readLocalBytes(fileId: string): Promise<Uint8Array> {
  const state = useAppStore.getState()
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  const operation = file && acquireEditorFileOperation(useAppStore.getState, file)
  if (
    !operation ||
    operation.context.target.kind !== 'local' ||
    operation.context.expectedExecutionHostId !== 'local' ||
    // Why: a tab stamped local passes the checks above even before its repo loads; null proves it.
    getConnectionIdForFile(file.worktreeId, file.filePath) !== null
  ) {
    throw new Error(fileOwnerUnresolvedMessage())
  }
  const read = await readRuntimeFileBytes(
    {
      target: operation.context.target,
      filePath: file.filePath,
      access: editorTabFileAccess(state, file)
    },
    PAGED_REMOTE_FILE_MAX_BYTES
  )
  operation.assertCurrent()
  if (read.kind !== 'ok') {
    throw new Error(
      translate(
        'auto.components.editor.EditorEncodingPreviewDialog.tooLarge',
        'File is larger than {{limit}}.',
        { limit: formatFileSize(PAGED_REMOTE_FILE_MAX_BYTES) }
      )
    )
  }
  if (read.bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
    throw new Error(
      translate('auto.components.editor.EditorContent.b9de81ba52', 'Binary file — cannot display')
    )
  }
  return read.bytes
}

async function decodeInChunks(
  bytes: Uint8Array,
  encoding: PreviewEncoding,
  isStale: () => boolean
): Promise<string> {
  const decoder = new TextDecoder(encoding, { fatal: true })
  let text = ''
  try {
    for (let offset = 0; offset < bytes.length && !isStale(); offset += DECODE_CHUNK_BYTES) {
      text += decoder.decode(bytes.subarray(offset, offset + DECODE_CHUNK_BYTES), { stream: true })
      await yieldToEventLoop()
    }
    return text + decoder.decode()
  } catch {
    throw new Error(
      translate(
        'auto.components.editor.EditorEncodingPreviewDialog.invalid',
        'This file is not valid {{encoding}}.',
        { encoding: ENCODING_LABELS[encoding] }
      )
    )
  }
}

/** Pages break after a line where one ends nearby. */
function pageStart(text: string, page: number): number {
  const offset = page * PAGE_CHARS
  if (offset >= text.length) {
    return text.length
  }
  const lineBreak = text.slice(offset - PAGE_CHARS, offset).lastIndexOf('\n')
  return lineBreak === -1 ? offset : offset - PAGE_CHARS + lineBreak + 1
}

/** A read-only look at the saved bytes in a chosen encoding; nothing here reaches the editor. */
export default function EditorEncodingPreviewDialog({
  fileId,
  onClose,
  onCloseAutoFocus
}: {
  fileId: string
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [encoding, setEncoding] = useState<PreviewEncoding>('utf-8')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<{ encoding: string; text?: string; error?: string }>()
  const snapshot = useRef<Promise<Uint8Array>>(null)

  useEffect(() => {
    let stale = false
    // Why: every encoding shows the same bytes, read once when the dialog opens.
    const bytes = snapshot.current ?? readLocalBytes(fileId)
    snapshot.current = bytes
    bytes
      .then((loaded) => decodeInChunks(loaded, encoding, () => stale))
      .then(
        (text) => ({ encoding, text }),
        (error: unknown) => ({
          encoding,
          error: formatFileLoadErrorMessage(error instanceof Error ? error.message : String(error))
        })
      )
      .then((next) => !stale && setResult(next))
    return () => {
      stale = true
    }
  }, [fileId, encoding])

  const shown = result?.encoding === encoding ? result : undefined
  const text = shown?.text ?? ''
  const pageCount = Math.ceil(text.length / PAGE_CHARS)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[80vh] flex-col sm:max-w-4xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="text-left">
          <DialogTitle>
            {t('auto.components.editor.EditorEncodingPreviewDialog.title', 'View with Encoding')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.editor.EditorEncodingPreviewDialog.description',
              'Saved file on disk, read-only, without unsaved edits.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            variant="segmented-pill"
            spacing={0.5}
            value={encoding}
            // Radix clears the value when the pressed item is pressed again; keep one selected.
            onValueChange={(value) => {
              if (value === 'utf-8' || value === 'gbk') {
                setEncoding(value)
                setPage(0)
              }
            }}
            aria-label={t('settings.general.diffFileEncoding', 'File encoding')}
          >
            {Object.entries(ENCODING_LABELS).map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {pageCount > 1 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                variant="outline"
                size="xs"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                {t('auto.components.TaskPage.297a805b64', 'Previous')}
              </Button>
              <span role="status" className="tabular-nums">
                {t('auto.components.editor.PdfFind.db56fcd6d2', '{{value0}} of {{value1}}', {
                  value0: page + 1,
                  value1: pageCount
                })}
              </span>
              <Button
                variant="outline"
                size="xs"
                disabled={page === pageCount - 1}
                onClick={() => setPage(page + 1)}
              >
                {t('auto.components.TaskPage.b73717af92', 'Next')}
              </Button>
            </div>
          ) : null}
        </div>
        {shown?.error ? (
          <div
            role="alert"
            className="flex min-h-0 flex-1 items-center justify-center text-center text-sm text-muted-foreground"
          >
            {shown.error}
          </div>
        ) : shown ? (
          <pre
            key={`${encoding}:${page}`}
            role="region"
            tabIndex={0}
            aria-label={ENCODING_LABELS[encoding]}
            className="min-h-0 flex-1 overflow-auto rounded-md bg-editor-surface p-3 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap outline-none scrollbar-editor focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {text.slice(pageStart(text, page), pageStart(text, page + 1))}
          </pre>
        ) : (
          <DelayedLoadingStatus
            className="min-h-0 flex-1 justify-center"
            label={t(
              'auto.components.editor.ExternalFileChangeCompareDialog.8fe30ab254',
              'Reading file from disk...'
            )}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
