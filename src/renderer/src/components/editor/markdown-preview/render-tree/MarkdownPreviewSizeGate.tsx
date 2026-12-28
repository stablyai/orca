import { useTranslate } from '@/i18n/use-translate'
import { isClipboardTextByteLengthOverLimit } from '../../../../../../shared/clipboard/clipboard-text'
import { LARGE_MARKDOWN_PREVIEW_MAX_BYTES } from '../document-worker/markdown-preview-document-types'
import { formatBytes } from '../../../../../../shared/text/format-bytes'

export function MarkdownPreviewSizeGate({
  content,
  isDiff = false,
  isInlinePreview = false,
  children
}: {
  content: string
  isDiff?: boolean
  isInlinePreview?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  if (!isClipboardTextByteLengthOverLimit(content, LARGE_MARKDOWN_PREVIEW_MAX_BYTES)) {
    return <>{children}</>
  }
  const limit = formatBytes(LARGE_MARKDOWN_PREVIEW_MAX_BYTES)
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
      <span>
        {isDiff
          ? t(
              'editor.markdownPreview.tooLargeInDiff',
              'File is larger than the {{limit}} preview limit. Switch to source mode to view the diff.',
              { limit }
            )
          : isInlinePreview
            ? t(
                'editor.markdownPreview.tooLargeInline',
                'File is larger than the {{limit}} preview limit. Switch to Source to view this file.',
                { limit }
              )
            : t(
                'editor.markdownPreview.tooLarge',
                'File is larger than the {{limit}} preview limit. Open the file to view its source.',
                { limit }
              )}
      </span>
    </div>
  )
}
