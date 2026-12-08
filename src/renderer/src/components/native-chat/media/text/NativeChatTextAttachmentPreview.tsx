import { Suspense, useMemo, useState, useEffect, useCallback } from 'react'
import { Code, Eye } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { MarkdownPreview } from '@/components/editor/editor-lazy-views'
import { MarkdownPreviewSizeGate } from '@/components/editor/markdown-preview/render-tree/MarkdownPreviewSizeGate'
import { saveNativeChatAttachment } from '../files/native-chat-attachment-save'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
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
  setError,
  t
}: {
  action: 'copy' | 'save'
  path: string
  source: AttachmentTextSource
  setBusy: (busy: boolean) => void
  setError: (error: string) => void
  t: Translate
}): Promise<void> {
  setError('')
  if (source.disposed) {
    return
  }
  setBusy(true)
  try {
    if (action === 'copy') {
      const content = await source.copyText()
      source.assertCurrent()
      await window.api.ui.writeClipboardText(content)
      source.assertCurrent()
      toast.success(
        t('components.native-chat.textAttachmentPreview.copiedContents', 'Copied contents')
      )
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
    }
  }
}

export function NativeChatTextAttachmentPreview({
  path,
  text,
  target,
  markdown = false,
  onClose
}: {
  path: string
  text?: string
  target: RuntimeClientTarget | null
  markdown?: boolean
  onClose: () => void
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  useUiLanguageRevision()
  const read = useMemo(() => createChatAttachmentReader(target, text), [target, text])
  const { source, revision, busy, error, setError, setBusy, demand, retry } =
    useAttachmentTextPreview(path, read)
  const [viewMode, setViewMode] = useState<'preview' | 'source'>(() =>
    markdown ? 'preview' : 'source'
  )
  const [loadedPreview, setLoadedPreview] = useState<LoadedMarkdownAttachmentPreview | null>(null)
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
  const name =
    text === undefined
      ? chatTextAttachmentName(
          path,
          t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
        )
      : t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  const run = (action: 'copy' | 'save') =>
    exportTextAttachment({ action, path, source, setBusy, setError, t })

  const copyTooLarge = (source.size ?? 0) > ATTACHMENT_TEXT_COPY_MAX_BYTES
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          source.dispose()
          onClose()
        }
      }}
    >
      <DialogContent className="flex h-[88vh] max-h-[calc(100vh-2rem)] min-h-0 w-[calc(100vw-2rem)] max-w-6xl flex-col overflow-hidden sm:max-w-6xl">
        <DialogHeader className="mr-8 min-w-0 shrink-0 text-left">
          <DialogTitle>
            <span className="block truncate">{name}</span>
          </DialogTitle>
          <DialogDescription>
            <span className="block truncate">
              {source.size === null
                ? t(
                    'components.native-chat.textAttachmentPreview.textAttachment',
                    'Text attachment'
                  )
                : t('components.native-chat.textAttachmentPreview.byteSize', '{{size}} bytes', {
                    size: source.size.toLocaleString(intlLocale)
                  })}
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {markdown ? (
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
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={busy || source.size === null || copyTooLarge}
            onClick={() => void run('copy')}
          >
            {t('components.native-chat.textAttachmentPreview.copyContents', 'Copy contents')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || source.size === null}
            onClick={() => void run('save')}
          >
            {t('components.native-chat.textAttachmentPreview.saveFile', 'Save file')}
          </Button>
          {busy ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                source.dispose()
                onClose()
              }}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
          ) : null}
        </div>
        {previewState.status === 'too-large' ? (
          <p className="shrink-0 text-sm text-muted-foreground">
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
            className="flex shrink-0 flex-wrap items-center gap-2 text-sm text-muted-foreground"
          >
            <span>
              {t(
                'components.native-chat.textAttachmentPreview.markdownPreviewFailed',
                "Couldn't render Markdown preview. Showing source instead."
              )}
            </span>
            <Button variant="outline" size="sm" disabled={busy} onClick={retry}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : null}
        {copyTooLarge ? (
          <p className="shrink-0 text-sm text-muted-foreground">
            {t(
              'components.native-chat.textAttachmentPreview.copyTooLarge',
              'This file is too large to copy. Save it instead.'
            )}
          </p>
        ) : null}
        {error ? (
          <div role="alert" className="shrink-0 text-sm">
            <p>{formatAttachmentPreviewError(error, t)}</p>
            <Button variant="outline" size="sm" disabled={busy} onClick={retry}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : null}
        {effectiveViewMode === 'preview' ? (
          <div
            className="min-h-0 flex-1 overflow-hidden rounded-md border border-border"
            onClickCapture={(event) => handleAttachmentMarkdownClickCapture(event, path)}
          >
            {previewState.status === 'ready' ? (
              <Suspense fallback={<MarkdownPreviewLoading />}>
                <MarkdownPreviewSizeGate content={previewState.content}>
                  <MarkdownPreview
                    content={previewState.content}
                    filePath={path}
                    sourceRuntimeEnvironmentId={
                      target?.kind === 'environment' ? target.environmentId : null
                    }
                    scrollCacheKey={`native-chat-attachment-preview:${path}`}
                    markdownAnnotationsEnabled={false}
                  />
                </MarkdownPreviewSizeGate>
              </Suspense>
            ) : (
              <MarkdownPreviewLoading />
            )}
          </div>
        ) : (
          <AttachmentTextScrollView source={source} revision={revision} demand={demand} />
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
