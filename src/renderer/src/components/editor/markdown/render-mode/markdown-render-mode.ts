import type { MarkdownViewMode } from '@/store/slices/editor/types/open-file'

export type MarkdownRenderMode = 'source' | 'rich-editor' | 'preview' | 'split'

export type MarkdownRenderState = {
  renderMode: MarkdownRenderMode
  richModeUnsupportedMessage: string | null
}

export function getMarkdownRenderMode({
  exceedsRichModeSizeLimit,
  hasRichModeUnsupportedContent,
  viewMode
}: {
  exceedsRichModeSizeLimit: boolean
  hasRichModeUnsupportedContent: boolean
  viewMode: MarkdownViewMode
}): MarkdownRenderMode {
  if (viewMode === 'source') {
    return 'source'
  }

  // Split keeps source editable beside a read-only preview, so unsupported syntax and size cannot corrupt it.
  if (viewMode === 'split') {
    return 'split'
  }

  // Explicit preview stays rendered even when rich editing is unsafe.
  if (viewMode === 'preview') {
    return 'preview'
  }

  // Keep large documents editable in Monaco without ProseMirror’s full-document rendering and serialization cost.
  if (exceedsRichModeSizeLimit) {
    return 'source'
  }

  // Preview preserves unsupported syntax; Source remains available for editing.
  return hasRichModeUnsupportedContent ? 'preview' : 'rich-editor'
}
