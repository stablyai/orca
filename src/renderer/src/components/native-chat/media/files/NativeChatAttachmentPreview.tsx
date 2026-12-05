import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { CsvViewer, ImageViewer, MediaViewer } from '@/components/editor/editor-lazy-views'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  ATTACHMENT_RANGE_BASE64_CHARS,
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
import { NativeChatTextAttachmentPreview } from '../text/NativeChatTextAttachmentPreview'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'
import { saveNativeChatAttachment } from './native-chat-attachment-save'
import { NativeChatAttachmentPreviewHeader } from './NativeChatAttachmentPreviewHeader'
import { useNativeChatAttachmentPreviewActions } from './use-native-chat-attachment-preview-actions'

// The editor pages CSVs past this size; a larger one opens as paged text instead of a grid.
const CSV_GRID_MAX_BYTES = 1024 * 1024

type Props = {
  path: string
  /** A live paste's text, which may not be saved anywhere yet. */
  text?: string
  target: RuntimeClientTarget | null
  runtimeContext?: RuntimeFileOperationArgs | null
  onClose: () => void
}

export function NativeChatAttachmentPreview({
  path,
  text,
  target,
  runtimeContext,
  onClose
}: Props) {
  const kind = nativeChatAttachmentPreviewKind(path)
  if (text !== undefined || kind === 'text') {
    return (
      <NativeChatTextAttachmentPreview
        path={path}
        text={text}
        target={target}
        runtimeContext={runtimeContext}
        onClose={onClose}
      />
    )
  }
  return (
    <FilePreviewDialog
      path={path}
      kind={kind}
      target={target}
      runtimeContext={runtimeContext}
      onClose={onClose}
    />
  )
}

/** The stored attachment's base64 ranges as read; each decodes alone, so Save writes them as they are. */
async function* storedRanges(
  path: string,
  target: RuntimeClientTarget | null,
  maxBytes: number,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void = () => {}
): AsyncGenerator<string> {
  const read = createChatAttachmentReader(target)
  for await (const range of attachmentBase64Ranges(
    (request) => read(request, signal),
    path,
    maxBytes
  )) {
    onProgress(range.offset, range.size)
    yield range.base64
  }
}

function* splitAtRanges(content: string): Generator<string> {
  for (let at = 0; at < content.length; at += ATTACHMENT_RANGE_BASE64_CHARS) {
    yield content.slice(at, at + ATTACHMENT_RANGE_BASE64_CHARS)
  }
}

type Loaded = {
  ranges: string[]
  size: number
  mediaUrl: string | null
  csv: string | null
  /** Whole base64, for the image and PDF viewers. */
  content: string
}

async function loadStoredAttachment(
  path: string,
  kind: NativeChatAttachmentPreviewKind,
  target: RuntimeClientTarget | null,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void
): Promise<Loaded> {
  // Players and the grid need bytes; each range is decoded as it arrives, not in one pass at the end.
  const parts: Uint8Array<ArrayBuffer>[] = []
  const ranges: string[] = []
  let size = 0
  const maxBytes = kind === 'csv' ? CSV_GRID_MAX_BYTES : AGENT_SESSION_ATTACHMENT_MAX_BYTES
  const whole = kind === 'image' || kind === 'pdf'
  for await (const range of storedRanges(path, target, maxBytes, signal, (bytes, total) => {
    size = total
    onProgress(bytes, total)
  })) {
    ranges.push(range)
    if (!whole) {
      parts.push(attachmentTextBytes(range))
    }
  }
  const blob = new Blob(parts, { type: filePreviewForPath(path)?.mimeType })
  const csv = kind === 'csv' ? await blob.text() : null
  signal.throwIfAborted()
  return {
    // Image and PDF viewers take one string; Save splits it back at range boundaries.
    ranges: whole ? [] : ranges,
    size,
    mediaUrl: kind === 'audio' || kind === 'video' ? URL.createObjectURL(blob) : null,
    csv,
    content: whole ? ranges.join('') : ''
  }
}

type LoadState =
  | { status: 'loading'; bytes: number; total: number }
  | ({ status: 'ready' } & Loaded)
  | { status: 'error'; error: unknown }
  // A CSV past the grid's limit reads as paged text.
  | { status: 'tooLargeForGrid' }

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
  runtimeContext,
  onClose
}: Omit<Props, 'text'> & { kind: NativeChatAttachmentPreviewKind }) {
  const t = useTranslate()
  const name = chatTextAttachmentName(path)
  const mimeType = filePreviewForPath(path)?.mimeType
  // A file with no viewer loads only when saved.
  const viewable = kind !== 'none'
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<LoadState>({ status: 'loading', bytes: 0, total: 0 })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  // Closing the dialog cancels its reads, a Save's included.
  const [closed] = useState(() => new AbortController())
  useEffect(
    () => () => {
      closed.abort()
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    },
    [closed]
  )
  useEffect(() => {
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    let mediaUrl: string | null = null
    setState({ status: 'loading', bytes: 0, total: 0 })
    loadStoredAttachment(
      path,
      kind,
      target,
      controller.signal,
      (bytes, total) => !controller.signal.aborted && setState({ status: 'loading', bytes, total })
    ).then(
      (loaded) => {
        mediaUrl = loaded.mediaUrl
        if (!controller.signal.aborted) {
          setState({ status: 'ready', ...loaded })
        }
      },
      (error: unknown) =>
        !controller.signal.aborted &&
        setState(
          kind === 'csv' && error instanceof AttachmentOverSizeLimitError
            ? { status: 'tooLargeForGrid' }
            : { status: 'error', error }
        )
    )
    return () => {
      controller.abort()
      if (mediaUrl) {
        URL.revokeObjectURL(mediaUrl)
      }
    }
  }, [attempt, kind, path, target, viewable])

  const loaded = state.status === 'ready' ? state : null
  const copyCsv = useCallback(() => {
    const csv = loaded?.csv
    if (csv === null || csv === undefined) {
      return
    }
    setSaveError('')
    void window.api.ui.writeClipboardText(csv).then(
      () => {
        if (closed.signal.aborted) {
          return
        }
        setCopied(true)
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current)
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null
          setCopied(false)
        }, 1500)
        toast.success(
          t('components.native-chat.textAttachmentPreview.copiedContents', 'Copied contents')
        )
      },
      (error: unknown) => {
        if (!closed.signal.aborted) {
          setSaveError(loadErrorMessage(error, t))
        }
      }
    )
  }, [closed.signal, loaded?.csv, t])

  const save = (): void => {
    setSaveError('')
    setSaving(true)
    const signal = closed.signal
    void saveNativeChatAttachment(
      name,
      loaded
        ? loaded.content
          ? splitAtRanges(loaded.content)
          : loaded.ranges
        : storedRanges(path, target, AGENT_SESSION_ATTACHMENT_MAX_BYTES, signal),
      () => signal.throwIfAborted()
    ).then(
      () => !signal.aborted && setSaving(false),
      (error: unknown) => {
        if (!signal.aborted) {
          setSaveError(loadErrorMessage(error, t))
          setSaving(false)
        }
      }
    )
  }

  const menuActions = useNativeChatAttachmentPreviewActions({
    path,
    canEditInApp: viewable,
    target,
    runtimeContext,
    onOpened: onClose
  })

  if (state.status === 'tooLargeForGrid') {
    return (
      <NativeChatTextAttachmentPreview
        path={path}
        target={target}
        runtimeContext={runtimeContext}
        onClose={onClose}
      />
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        surface="panel"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[88vh] max-h-[calc(100vh-2rem)] min-h-0 w-[calc(100vw-2rem)] max-w-6xl flex-col overflow-hidden sm:max-w-6xl"
      >
        <NativeChatAttachmentPreviewHeader
          filePath={path}
          title={name}
          copy={
            kind === 'csv'
              ? {
                  onCopy: copyCsv,
                  disabled: saving || loaded?.csv === null || loaded?.csv === undefined,
                  copied
                }
              : undefined
          }
          save={{
            onSave: save,
            disabled: saving || (viewable && !loaded),
            saving
          }}
          menuActions={menuActions}
        />
        {saveError ? (
          <div
            role="alert"
            className="shrink-0 border-b border-border bg-muted/30 px-4 py-2 text-sm text-muted-foreground"
          >
            {saveError}
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!viewable ? (
            <PreviewMessage>
              {t(
                'components.native-chat.attachmentPreview.noPreview',
                "This file type can't be previewed here. Save it to open it in another app."
              )}
            </PreviewMessage>
          ) : state.status === 'error' ? (
            <PreviewMessage>
              <span role="alert">{loadErrorMessage(state.error, t)}</span>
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
