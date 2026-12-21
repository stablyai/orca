import type { OpenFile } from '@/store/slices/editor/types/open-file'

/** A preview can show the source buffer or an explicitly loaded disk snapshot. */
export function markdownPreviewContent(
  preview: Pick<OpenFile, 'markdownPreviewSourceFileId' | 'markdownPreviewDiskOnly' | 'filePath'>,
  editBuffers: Record<string, string>,
  diskContent: string
): { sourceFileId: string; content: string } {
  const sourceFileId = preview.markdownPreviewSourceFileId ?? preview.filePath
  return {
    sourceFileId,
    content: preview.markdownPreviewDiskOnly
      ? diskContent
      : (editBuffers[sourceFileId] ?? diskContent)
  }
}
