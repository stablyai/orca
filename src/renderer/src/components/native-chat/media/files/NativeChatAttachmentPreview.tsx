import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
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
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import {
  nativeChatAttachmentPreviewKind,
  type NativeChatAttachmentPreviewKind
} from '../../../../../../shared/native-chat/attachments/native-chat-attachment-preview-kind'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { nativeChatFileType } from '../../files/NativeChatFileCard'
import { NativeChatTextAttachmentPreview } from '../text/NativeChatTextAttachmentPreview'
import {
  NativeChatAttachmentTooLargeError,
  nativeChatAttachmentBytes,
  readNativeChatAttachmentFile,
  type NativeChatAttachmentFile
} from './native-chat-attachment-file-read'
import { saveNativeChatAttachment } from './native-chat-attachment-save'

type Props = {
  path: string
  /** A live paste's text, which may not be saved anywhere yet. */
  text?: string
  context: RuntimeFileOperationArgs | null
  onClose: () => void
}

/** Opens an attachment in the viewer its type has: text, table, PDF, image, audio, video, or none. */
export function NativeChatAttachmentPreview({ path, text, context, onClose }: Props) {
  const kind = nativeChatAttachmentPreviewKind(path)
  // Stored text pages through its own reader; a file elsewhere is read whole like any other kind.
  if (text !== undefined || (kind === 'text' && isChatAttachmentStorePath(path))) {
    return (
      <NativeChatTextAttachmentPreview
        path={path}
        text={text}
        target={context?.target ?? null}
        onClose={onClose}
      />
    )
  }
  return <FilePreviewDialog path={path} kind={kind} context={context} onClose={onClose} />
}

type LoadState =
  | { status: 'loading'; bytes: number; total: number }
  | { status: 'ready'; file: NativeChatAttachmentFile }
  | { status: 'error'; message: string }

function loadErrorMessage(error: unknown, t: Translate): string {
  return error instanceof NativeChatAttachmentTooLargeError
    ? t('components.native-chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
    : error instanceof Error && error.message
      ? error.message
      : t('components.native-chat.attachmentPreview.loadFailed', "Couldn't load this attachment.")
}

function FilePreviewDialog({
  path,
  kind,
  context,
  onClose
}: {
  path: string
  kind: NativeChatAttachmentPreviewKind
  context: RuntimeFileOperationArgs | null
  onClose: () => void
}) {
  const t = useTranslate()
  const name = chatTextAttachmentName(path)
  // A file with no viewer loads only when saved.
  const viewable = kind !== 'none'
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<LoadState>({ status: 'loading', bytes: 0, total: 0 })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // A new context object for the same owner must not restart a read.
  const contextKey = JSON.stringify(context)
  const latest = useRef({ context, t })
  latest.current = { context, t }
  useEffect(() => {
    const { context, t } = latest.current
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    setState({ status: 'loading', bytes: 0, total: 0 })
    if (!context) {
      setState({
        status: 'error',
        message: t(
          'components.native-chat.attachmentPreview.hostUnavailable',
          'The attachment host is unavailable. Reconnect and retry.'
        )
      })
      return
    }
    readNativeChatAttachmentFile(path, context, controller.signal, (bytes, total) => {
      if (!controller.signal.aborted) {
        setState({ status: 'loading', bytes, total })
      }
    }).then(
      (file) => !controller.signal.aborted && setState({ status: 'ready', file }),
      (error: unknown) =>
        !controller.signal.aborted &&
        setState({ status: 'error', message: loadErrorMessage(error, t) })
    )
    return () => controller.abort()
  }, [attempt, contextKey, path, viewable])

  const file = state.status === 'ready' ? state.file : null
  const save = async (): Promise<void> => {
    setSaveError('')
    setSaving(true)
    try {
      let loaded = file
      if (!loaded) {
        if (!context) {
          throw new Error(
            t(
              'components.native-chat.attachmentPreview.hostUnavailable',
              'The attachment host is unavailable. Reconnect and retry.'
            )
          )
        }
        loaded = await readNativeChatAttachmentFile(
          path,
          context,
          new AbortController().signal,
          () => {}
        )
      }
      const bytes =
        loaded.kind === 'url'
          ? new Uint8Array(await (await fetch(loaded.url)).arrayBuffer())
          : nativeChatAttachmentBytes(loaded)
      await saveNativeChatAttachment(
        name,
        (async function* () {
          yield bytes
        })()
      )
    } catch (error) {
      setSaveError(loadErrorMessage(error, t))
    } finally {
      setSaving(false)
    }
  }

  const size = file?.size ?? (state.status === 'loading' ? state.total : 0)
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
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void save()}>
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
          ) : file ? (
            <Suspense fallback={<PreviewLoading />}>
              <AttachmentViewer path={path} kind={kind} file={file} />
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

function AttachmentViewer({
  path,
  kind,
  file
}: {
  path: string
  kind: NativeChatAttachmentPreviewKind
  file: NativeChatAttachmentFile
}) {
  const mimeType = filePreviewForPath(path)?.mimeType
  // Media plays from a URL: the host's range-read one, or a blob of the bytes read here.
  const blobUrl = useMemo(
    () =>
      (kind === 'audio' || kind === 'video') && file.kind === 'base64'
        ? URL.createObjectURL(new Blob([nativeChatAttachmentBytes(file)], { type: mimeType }))
        : null,
    [file, kind, mimeType]
  )
  useEffect(() => () => (blobUrl ? URL.revokeObjectURL(blobUrl) : undefined), [blobUrl])
  const text =
    file.kind === 'text'
      ? file.text
      : file.kind === 'base64' && (kind === 'csv' || kind === 'text')
        ? new TextDecoder().decode(nativeChatAttachmentBytes(file))
        : ''
  if (kind === 'image' || kind === 'pdf') {
    return (
      <ImageViewer
        content={file.kind === 'base64' ? file.base64 : ''}
        src={file.kind === 'url' ? file.url : undefined}
        byteSize={file.size}
        filePath={path}
        mimeType={mimeType}
      />
    )
  }
  if (kind === 'audio' || kind === 'video') {
    const src = file.kind === 'url' ? file.url : blobUrl
    return src && mimeType ? <MediaViewer src={src} mimeType={mimeType} filePath={path} /> : null
  }
  if (kind === 'csv') {
    return <CsvViewer content={text} filePath={path} />
  }
  return (
    <pre className="scrollbar-sleek min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-foreground">
      {text}
    </pre>
  )
}
