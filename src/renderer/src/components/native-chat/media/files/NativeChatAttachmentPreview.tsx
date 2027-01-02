import { Suspense, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ImagePreviewEscapeContext } from '@/components/ui/image-preview-escape-context'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { CsvViewer, ImageViewer, MediaViewer } from '@/components/editor/editor-lazy-views'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES
} from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  ATTACHMENT_RANGE_BASE64_CHARS,
  AttachmentOverSizeLimitError
} from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import {
  nativeChatAttachmentPreviewKind,
  type NativeChatAttachmentPreviewKind
} from '../../../../../../shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { chatTextAttachmentName } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { NativeChatTextAttachmentPreview } from '../text/NativeChatTextAttachmentPreview'
import { formatAttachmentPreviewError } from '../text/native-chat-text-attachment-error'
import { saveNativeChatAttachment } from './native-chat-attachment-save'
import { NativeChatAttachmentPreviewHeader } from './NativeChatAttachmentPreviewHeader'
import { storedRanges } from './native-chat-stored-attachment-load'
import { useNativeChatAttachmentPreviewLoad } from './use-native-chat-attachment-preview-load'
import { useNativeChatAttachmentPreviewActions } from './use-native-chat-attachment-preview-actions'

type Props = {
  path: string
  /** A live paste's text, which may not be saved anywhere yet. */
  text?: string
  /** Owning draft scope when the attachment is still pending on this device. */
  stagedScope?: string
  target: RuntimeClientTarget | null
  runtimeContext?: RuntimeFileOperationArgs | null
  onClose: () => void
}

export function NativeChatAttachmentPreview({
  path,
  text,
  stagedScope,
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
        stagedScope={stagedScope}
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
      stagedScope={stagedScope}
      target={target}
      runtimeContext={runtimeContext}
      onClose={onClose}
    />
  )
}

function* splitAtRanges(content: string): Generator<string> {
  for (let at = 0; at < content.length; at += ATTACHMENT_RANGE_BASE64_CHARS) {
    yield content.slice(at, at + ATTACHMENT_RANGE_BASE64_CHARS)
  }
}

function loadErrorMessage(error: unknown, t: Translate): string {
  return error instanceof AttachmentOverSizeLimitError
    ? t('components.native-chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
    : error instanceof Error && error.message
      ? formatAttachmentPreviewError(error.message, t)
      : t('components.native-chat.attachmentPreview.loadFailed', "Couldn't load this attachment.")
}

function FilePreviewDialog({
  path,
  kind,
  stagedScope,
  target,
  runtimeContext,
  onClose
}: Omit<Props, 'text'> & { kind: NativeChatAttachmentPreviewKind }) {
  const t = useTranslate()
  const name = chatTextAttachmentName(path)
  const mimeType = filePreviewForPath(path)?.mimeType
  // A file with no viewer loads only when saved.
  const viewable = kind !== 'none'
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // Closing the dialog cancels its reads, a Save's included.
  const [closed] = useState(() => new AbortController())
  useEffect(() => () => closed.abort(), [closed])
  const { state, retry } = useNativeChatAttachmentPreviewLoad({ path, kind, stagedScope, target })

  const loaded = state.status === 'ready' ? state : null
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
        : storedRanges(
            path,
            target,
            AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES,
            signal,
            undefined,
            stagedScope
          ),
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

  const menu = useNativeChatAttachmentPreviewActions({
    path,
    isClientFile: Boolean(stagedScope),
    canEditInApp: viewable,
    target,
    runtimeContext,
    onOpened: onClose
  })

  if (state.status === 'tooLargeForGrid') {
    return (
      <NativeChatTextAttachmentPreview
        path={path}
        stagedScope={stagedScope}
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
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus({ preventScroll: true })
          }
        }}
        className="flex h-[88vh] max-h-[calc(100vh-2rem)] min-h-0 w-[calc(100vw-2rem)] max-w-6xl flex-col overflow-hidden sm:max-w-6xl"
      >
        <ImagePreviewEscapeContext value={saving ? null : onClose}>
          <NativeChatAttachmentPreviewHeader
            filePath={path}
            title={name}
            save={{
              onSave: save,
              // A preview that failed (too large to view, say) still saves from the host.
              disabled: saving || (viewable && state.status === 'loading'),
              saving
            }}
            menu={menu}
          />
        </ImagePreviewEscapeContext>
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
              {state.error instanceof AttachmentOverSizeLimitError ? null : (
                <Button variant="outline" size="sm" onClick={retry}>
                  {t('common.retry', 'Retry')}
                </Button>
              )}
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
