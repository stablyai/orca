import { useMemo, useRef, useState, useEffect, useCallback } from 'react'
import { Code, Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { MarkdownPreview } from '@/components/editor/editor-lazy-views'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { MarkdownPreviewSizeGate } from '@/components/editor/markdown-preview/render-tree/MarkdownPreviewSizeGate'
import { saveNativeChatAttachment } from '../files/native-chat-attachment-save'
import { NativeChatAttachmentPreviewHeader } from '../files/NativeChatAttachmentPreviewHeader'
import { useNativeChatAttachmentPreviewActions } from '../files/use-native-chat-attachment-preview-actions'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createAttachmentTextPreviewHook } from '../../../../../../shared/attachment-text/use-attachment-text-preview'
import {
  ATTACHMENT_TEXT_COPY_MAX_BYTES,
  type AttachmentTextSource
} from '../../../../../../shared/attachment-text/attachment-text-source'
import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import { AttachmentTextScrollView } from './AttachmentTextScrollView'
import {
  handleAttachmentMarkdownClickCapture,
  MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES,
  MarkdownAttachmentPreviewTooLargeError,
  readMarkdownAttachmentPreviewText,
  resolveMarkdownAttachmentPreviewState,
  type LoadedMarkdownAttachmentPreview
} from './markdown-attachment-preview'
import { formatAttachmentPreviewError } from './native-chat-text-attachment-error'
import { createChatAttachmentReader } from './native-chat-text-attachment-read'
import { chatTextAttachmentName } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

const useAttachmentTextPreview = createAttachmentTextPreviewHook({
  useState,
  useEffect,
  useCallback
})

async function exportTextAttachment({
  action,
  path,
  source,
  setBusy,
  setBusyAction,
  setError,
  onCopied,
  t
}: {
  action: 'copy' | 'save'
  path: string
  source: AttachmentTextSource
  setBusy: (busy: boolean) => void
  setBusyAction: (action: 'copy' | 'save' | null) => void
  setError: (error: string) => void
  onCopied: () => void
  t: Translate
}): Promise<void> {
  setError('')
  if (source.disposed) {
    return
  }
  setBusy(true)
  setBusyAction(action)
  try {
    if (action === 'copy') {
      const content = await source.copyText()
      source.assertCurrent()
      // Only clipboard write failures toast here; read and staleness errors stay in the banner.
      const written = await copyClipboardText({
        text: content,
        failureMessage: t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy')
      })
      if (!written) {
        return
      }
      source.assertCurrent()
      onCopied()
    } else {
      await saveNativeChatAttachment(
        path.split(/[\\/]/).at(-1) || 'attachment.txt',
        source.bytes(),
        () => source.assertCurrent()
      )
    }
  } catch (cause) {
    if (!source.disposed) {
      setError(cause instanceof Error ? cause.message : 'Unable to export attachment. Try again.')
    }
  } finally {
    if (!source.disposed) {
      setBusy(false)
      setBusyAction(null)
    }
  }
}

export function NativeChatTextAttachmentPreview({
  path,
  text,
  stagedScope,
  target,
  runtimeContext,
  markdown = false,
  onClose
}: {
  path: string
  text?: string
  stagedScope?: string
  target: RuntimeClientTarget | null
  runtimeContext?: RuntimeFileOperationArgs | null
  markdown?: boolean
  onClose: () => void
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const read = useMemo(
    () => createChatAttachmentReader(target, text, stagedScope),
    [stagedScope, target, text]
  )
  const { source, revision, busy, error, setError, setBusy, demand, retry } =
    useAttachmentTextPreview(path, read)
  const [viewMode, setViewMode] = useState<'preview' | 'source'>(() =>
    markdown ? 'preview' : 'source'
  )
  const [loadedPreview, setLoadedPreview] = useState<LoadedMarkdownAttachmentPreview | null>(null)
  const handleRenderFailure = useCallback(() => {
    if (!source.disposed) {
      setLoadedPreview({ source, state: { status: 'failed' } })
    }
  }, [source])
  const previewState = resolveMarkdownAttachmentPreviewState({
    markdown,
    text,
    source,
    error,
    loadedPreview
  })
  const needsAsyncMarkdownLoad =
    markdown &&
    text === undefined &&
    source.size !== null &&
    !error &&
    previewState.status === 'loading'

  useEffect(() => {
    if (!needsAsyncMarkdownLoad) {
      return
    }
    let cancelled = false
    void readMarkdownAttachmentPreviewText(source, MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES).then(
      (content) => {
        if (!cancelled && !source.disposed) {
          setLoadedPreview({ source, state: { status: 'ready', content } })
        }
      },
      (cause: unknown) => {
        if (!cancelled && !source.disposed) {
          setLoadedPreview({
            source,
            state:
              cause instanceof MarkdownAttachmentPreviewTooLargeError
                ? { status: 'too-large' }
                : { status: 'failed' }
          })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [needsAsyncMarkdownLoad, source])

  const previewUnavailable = previewState.status === 'too-large' || previewState.status === 'failed'
  const effectiveViewMode = !markdown || previewUnavailable ? 'source' : viewMode
  const [busyAction, setBusyAction] = useState<'copy' | 'save' | null>(null)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    },
    []
  )

  const markCopied = useCallback(() => {
    setCopied(true)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, 1500)
  }, [])

  const close = useCallback(() => {
    source.dispose()
    onClose()
  }, [source, onClose])

  const name =
    text === undefined
      ? chatTextAttachmentName(
          path,
          t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
        )
      : t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  const run = (action: 'copy' | 'save') =>
    exportTextAttachment({
      action,
      path,
      source,
      setBusy,
      setBusyAction,
      setError,
      onCopied: markCopied,
      t
    })

  const copyTooLarge = (source.size ?? 0) > ATTACHMENT_TEXT_COPY_MAX_BYTES
  const menu = useNativeChatAttachmentPreviewActions({
    path,
    isUnsavedPaste: text !== undefined,
    isClientFile: Boolean(stagedScope),
    target,
    runtimeContext,
    onOpened: close
  })

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          close()
        }
      }}
    >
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
        <span role="status" className="sr-only">
          {copied &&
            t('components.native-chat.textAttachmentPreview.copiedContents', 'Copied contents')}
        </span>
        <NativeChatAttachmentPreviewHeader
          filePath={text !== undefined ? 'pasted.txt' : path}
          title={name}
          copy={{
            onCopy: () => void run('copy'),
            disabled: busy || source.size === null || copyTooLarge,
            copied,
            tooLarge: copyTooLarge
          }}
          save={{
            onSave: () => void run('save'),
            disabled: busy || source.size === null,
            saving: busy && busyAction === 'save'
          }}
          menu={menu}
          viewControls={
            markdown ? (
              <ToggleGroup
                type="single"
                variant="segmented"
                size="sm"
                aria-label={t('components.native-chat.textAttachmentPreview.viewMode', 'View mode')}
                value={effectiveViewMode}
                onValueChange={(next) => {
                  if (next === 'preview' || next === 'source') {
                    setViewMode(next)
                  }
                }}
              >
                <ToggleGroupItem value="preview" disabled={previewUnavailable}>
                  <Eye className="size-3.5" />
                  {t('components.native-chat.textAttachmentPreview.preview', 'Preview')}
                </ToggleGroupItem>
                <ToggleGroupItem value="source">
                  <Code className="size-3.5" />
                  {t('components.native-chat.textAttachmentPreview.source', 'Source')}
                </ToggleGroupItem>
              </ToggleGroup>
            ) : null
          }
        />
        {previewState.status === 'too-large' ? (
          <p className="shrink-0 border-b border-border px-4 py-2 text-sm text-muted-foreground">
            {t(
              'components.native-chat.textAttachmentPreview.markdownPreviewTooLarge',
              'This file is larger than the {{limit}} Markdown preview limit. Showing source instead.',
              { limit: formatBytesOneDecimal(MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES) }
            )}
          </p>
        ) : null}
        {previewState.status === 'failed' && !error ? (
          <div
            role="status"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm text-muted-foreground"
          >
            <span>
              {t(
                'components.native-chat.textAttachmentPreview.markdownPreviewFailed',
                "Couldn't render Markdown preview. Showing source instead."
              )}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setViewMode('preview')
                retry()
              }}
            >
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/30 px-4 py-2.5 text-sm"
          >
            <p className="min-w-0">{formatAttachmentPreviewError(error, t)}</p>
            {error === 'This file is too large to preview.' ? null : (
              <Button variant="outline" size="sm" disabled={busy} onClick={retry}>
                {t('common.retry', 'Retry')}
              </Button>
            )}
          </div>
        ) : null}
        {effectiveViewMode === 'preview' ? (
          <div
            className="min-h-0 flex-1 overflow-hidden bg-editor-surface"
            onClickCapture={(event) => handleAttachmentMarkdownClickCapture(event, path)}
          >
            {previewState.status === 'ready' ? (
              <RecoverableRenderErrorBoundary
                boundaryId="native-chat-markdown-attachment-preview"
                surface="modal"
                onError={handleRenderFailure}
                fallback={() => null}
              >
                <MarkdownPreviewSizeGate content={previewState.content}>
                  <MarkdownPreview.WithFallback
                    fallback={<MarkdownPreviewLoading />}
                    content={previewState.content}
                    filePath={path}
                    sourceRuntimeEnvironmentId={
                      target?.kind === 'environment' ? target.environmentId : null
                    }
                    scrollCacheKey={`native-chat-attachment-preview:${path}`}
                    markdownAnnotationsEnabled={false}
                    onRenderFailure={handleRenderFailure}
                  />
                </MarkdownPreviewSizeGate>
              </RecoverableRenderErrorBoundary>
            ) : (
              <MarkdownPreviewLoading />
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col bg-editor-surface pt-2">
            <AttachmentTextScrollView source={source} revision={revision} demand={demand} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function MarkdownPreviewLoading() {
  const t = useTranslate()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <LoadingSpinner className="size-5" />
      <span>{t('components.native-chat.attachmentPreview.loading', 'Loading attachment…')}</span>
    </div>
  )
}
