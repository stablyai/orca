import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../src/shared/mobile-bridge/mobile-bridge-frame-bytes'
import { getUtf8ByteLength } from '../../../../src/shared/text/utf8-byte-limits'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'

// Leave room for the RPC envelope, file target, and disk precondition.
const MOBILE_FILE_SAVE_CONTENT_BUDGET_BYTES = MOBILE_BRIDGE_MAX_FRAME_BYTES - 4 * 1024

export function isEditableMobileFilePreview(
  preview: MobileFilePreviewResult,
  readOnly = false
): boolean {
  if (readOnly) {
    return false
  }
  const content = fileTextOfPreview(preview)
  return (
    content !== null &&
    getUtf8ByteLength(JSON.stringify(content)) <= MOBILE_FILE_SAVE_CONTENT_BUDGET_BYTES
  )
}

export function hasUnsavedMobileFilePreviewDraft({
  draftSourceKey,
  previewSourceKey,
  draftContent,
  savedContent
}: {
  draftSourceKey: string | null
  previewSourceKey: string | null
  draftContent: string
  savedContent: string
}): boolean {
  return draftSourceKey === previewSourceKey && draftContent !== savedContent
}

export function shouldKeepDirtyDraftOnPreviewLoadResult(
  preserveDirtyDraft: boolean,
  result: MobileFilePreviewResult
): result is Extract<MobileFilePreviewResult, { status: 'error' | 'waiting' }> {
  return preserveDirtyDraft && (result.status === 'error' || result.status === 'waiting')
}

export function terminalArtifactPreviewMatchesBase(
  preview: MobileFilePreviewResult,
  baseContent: string
): boolean {
  if (preview.status === 'empty') {
    return baseContent.length === 0
  }
  return (
    preview.status === 'ready' &&
    preview.kind !== 'image' &&
    preview.kind !== 'media' &&
    preview.content === baseContent
  )
}

/** Whole text for disk comparison. U+FFFD can stand for bytes the host could not decode. */
export function fileTextOfPreview(preview: MobileFilePreviewResult): string | null {
  if (preview.status === 'empty') {
    return ''
  }
  return preview.status === 'ready' &&
    preview.kind !== 'image' &&
    preview.kind !== 'media' &&
    !preview.truncated &&
    preview.readOnly !== true &&
    !preview.content.includes('�')
    ? preview.content
    : null
}

/** The preview after a save wrote `fileText`, so leaving the editor shows what disk now holds. */
export function previewWithSavedText(
  preview: MobileFilePreviewResult,
  fileText: string
): MobileFilePreviewResult {
  if ((preview.status !== 'ready' && preview.status !== 'empty') || !('kind' in preview)) {
    return preview
  }
  if (preview.kind === 'image' || preview.kind === 'media') {
    return preview
  }
  return fileText.length === 0
    ? { status: 'empty', kind: preview.kind }
    : {
        status: 'ready',
        kind: preview.kind,
        content: fileText,
        truncated: false,
        byteLength: getUtf8ByteLength(fileText)
      }
}
