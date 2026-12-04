import { Suspense, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { CsvViewer, ImageViewer, MediaViewer } from '@/components/editor/editor-lazy-views'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  attachmentBase64Ranges,
  AttachmentOverSizeLimitError
} from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextBytes } from '../../../../../../shared/attachment-text/attachment-text-source'
import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import {
  nativeChatAttachmentPreviewKind,
  type NativeChatAttachmentPreviewKind
} from '../../../../../../shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { chatTextAttachmentName } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { nativeChatFileType } from '../../files/NativeChatFileCard'
import { NativeChatTextAttachmentPreview } from '../text/NativeChatTextAttachmentPreview'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'
import { saveNativeChatAttachment } from './native-chat-attachment-save'

// The editor pages CSVs past this size; a larger one opens as paged text instead of a grid.
const CSV_GRID_MAX_BYTES = 1024 * 1024

type Props = {
  path: string
  /** A live paste's text, which may not be saved anywhere yet. */
  text?: string
  target: RuntimeClientTarget | null
  onClose: () => void
}

export function NativeChatAttachmentPreview({ path, text, target, onClose }: Props) {
  const kind = nativeChatAttachmentPreviewKind(path)
  const [csvAsText, setCsvAsText] = useState(false)
  if (text !== undefined || kind === 'text' || csvAsText) {
    return (
      <NativeChatTextAttachmentPreview path={path} text={text} target={target} onClose={onClose} />
    )
  }
  return (
    <FilePreviewDialog
      path={path}
      kind={kind}
      target={target}
      onClose={onClose}
      onTooLarge={kind === 'csv' ? () => setCsvAsText(true) : undefined}
    />
  )
}

function storedAttachmentRanges(
  path: string,
  target: RuntimeClientTarget | null,
  maxBytes: number,
  signal: AbortSignal
): AsyncGenerator<{ base64: string; offset: number; size: number }> {
  const read = createChatAttachmentReader(target)
  return attachmentBase64Ranges((request) => read(request, signal), path, maxBytes)
}

type LoadState =
  | { status: 'loading'; bytes: number; total: number }
  | {
      status: 'ready'
      /** The read's own ranges: each decodes alone, so Save writes them as they are. */
      ranges: string[]
      size: number
      mediaUrl: string | null
      csv: string | null
      content: string
    }
  | { status: 'error'; message: string }

function loadErrorMessage(error: unknown, t: Translate): string {
  return error instanceof AttachmentOverSizeLimitError
    ? t('components.native-chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
    : error instanceof Error && error.message
      ? error.message
      : t('components.native-chat.attachmentPreview.loadFailed', "Couldn't load this attachment.")
}

function FilePreviewDialog({
  path,
  kind,
  target,
  onClose,
  onTooLarge
}: Omit<Props, 'text'> & { kind: NativeChatAttachmentPreviewKind; onTooLarge?: () => void }) {
  const t = useTranslate()
  const name = chatTextAttachmentName(path)
  const mimeType = filePreviewForPath(path)?.mimeType
  // A file with no viewer loads only when saved.
  const viewable = kind !== 'none'
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<LoadState>({ status: 'loading', bytes: 0, total: 0 })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // Closing the dialog cancels its reads, a Save's included.
  const closed = useRef(new AbortController())
  useEffect(() => () => closed.current.abort(), [])
  const latest = useRef({ t, onTooLarge, target })
  latest.current = { t, onTooLarge, target }
  const targetKey = JSON.stringify(target)
  useEffect(() => {
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    let mediaUrl: string | null = null
    // Players and the grid need bytes; each range is decoded as it arrives, not in one pass at the end.
    const parts = kind === 'image' || kind === 'pdf' ? null : ([] as Uint8Array<ArrayBuffer>[])
    setState({ status: 'loading', bytes: 0, total: 0 })
    void (async () => {
      const ranges: string[] = []
      let size = 0
      for await (const range of storedAttachmentRanges(
        path,
        latest.current.target,
        kind === 'csv' ? CSV_GRID_MAX_BYTES : AGENT_SESSION_ATTACHMENT_MAX_BYTES,
        controller.signal
      )) {
        ranges.push(range.base64)
        parts?.push(attachmentTextBytes(range.base64))
        size = range.size
        if (!controller.signal.aborted) {
          setState({ status: 'loading', bytes: range.offset, total: size })
        }
      }
      const blob = new Blob(parts ?? [], { type: mimeType })
      const csv = kind === 'csv' ? await blob.text() : null
      controller.signal.throwIfAborted()
      mediaUrl = kind === 'audio' || kind === 'video' ? URL.createObjectURL(blob) : null
      const content = kind === 'image' || kind === 'pdf' ? ranges.join('') : ''
      setState({ status: 'ready', ranges, size, mediaUrl, csv, content })
    })().catch((error: unknown) => {
      if (controller.signal.aborted) {
        return
      }
      if (error instanceof AttachmentOverSizeLimitError && latest.current.onTooLarge) {
        latest.current.onTooLarge()
        return
      }
      setState({ status: 'error', message: loadErrorMessage(error, latest.current.t) })
    })
    return () => {
      controller.abort()
      if (mediaUrl) {
        URL.revokeObjectURL(mediaUrl)
      }
    }
    // targetKey stands for target: a new object for the same owner must not restart a read.
  }, [attempt, kind, mimeType, path, targetKey, viewable])

  const loaded = state.status === 'ready' ? state : null
  const save = async (): Promise<void> => {
    setSaveError('')
    setSaving(true)
    const signal = closed.current.signal
    try {
      await saveNativeChatAttachment(
        name,
        loaded?.ranges ??
          (async function* () {
            const ranges = storedAttachmentRanges(
              path,
              target,
              AGENT_SESSION_ATTACHMENT_MAX_BYTES,
              signal
            )
            for await (const range of ranges) {
              yield range.base64
            }
          })(),
        () => signal.throwIfAborted()
      )
    } catch (error) {
      if (!signal.aborted) {
        setSaveError(loadErrorMessage(error, t))
      }
    } finally {
      if (!signal.aborted) {
        setSaving(false)
      }
    }
  }

  const size = loaded?.size ?? (state.status === 'loading' ? state.total : 0)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[88vh] max-h-[calc(100vh-2rem)] min-h-0 w-[calc(100vw-2rem)] max-w-6xl flex-col overflow-hidden sm:max-w-6xl">
        <DialogHeader className="mr-8 min-w-0 shrink-0 text-left">
          <DialogTitle>
            <span className="block truncate">{name}</span>
          </DialogTitle>
          <DialogDescription>
            <span className="block truncate">
              {size > 0
                ? `${nativeChatFileType(path)} · ${formatBytesOneDecimal(size)}`
                : nativeChatFileType(path)}
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={saving || (viewable && !loaded)}
            onClick={() => void save()}
          >
            {saving ? <LoadingSpinner className="size-3.5" /> : null}
            {t('components.native-chat.textAttachmentPreview.saveFile', 'Save file')}
          </Button>
          {saveError ? (
            <span role="alert" className="text-sm text-muted-foreground">
              {saveError}
            </span>
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
          {!viewable ? (
            <PreviewMessage>
              {t(
                'components.native-chat.attachmentPreview.noPreview',
                "This file type can't be previewed here. Save it to open it in another app."
              )}
            </PreviewMessage>
          ) : state.status === 'error' ? (
            <PreviewMessage>
              <span role="alert">{state.message}</span>
              <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                {t('common.retry', 'Retry')}
              </Button>
            </PreviewMessage>
          ) : loaded ? (
            <Suspense fallback={<PreviewLoading />}>
              {loaded.csv !== null ? (
                <CsvViewer content={loaded.csv} filePath={path} />
              ) : loaded.mediaUrl && mimeType ? (
                <MediaViewer src={loaded.mediaUrl} mimeType={mimeType} filePath={path} />
              ) : (
                <ImageViewer
                  content={loaded.content}
                  byteSize={loaded.size}
                  filePath={path}
                  mimeType={mimeType}
                />
              )}
            </Suspense>
          ) : (
            <PreviewLoading
              progress={
                state.status === 'loading' && state.total > 0
                  ? t(
                      'components.native-chat.attachmentPreview.loadingProgress',
                      '{{loaded}} of {{total}}',
                      {
                        loaded: formatBytesOneDecimal(state.bytes),
                        total: formatBytesOneDecimal(state.total)
                      }
                    )
                  : undefined
              }
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function PreviewMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

function PreviewLoading({ progress }: { progress?: string }) {
  const t = useTranslate()
  return (
    <PreviewMessage>
      <LoadingSpinner className="size-5" />
      <span>
        {t('components.native-chat.attachmentPreview.loading', 'Loading attachment…')}
        {progress ? ` ${progress}` : ''}
      </span>
    </PreviewMessage>
  )
}
