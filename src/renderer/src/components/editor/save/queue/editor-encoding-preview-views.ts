import type { AppState } from '@/store/types'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'

// Legacy-encoded previews live in panel state, which the save queue cannot see. Without this,
// Overwrite on a writable tab would re-encode the preview as UTF-8 despite the read-only notice.
const encodingPreviewViews = new Set<string>()

export function setEditorEncodingPreviewView(fileId: string, isPreview: boolean): void {
  if (isPreview) {
    encodingPreviewViews.add(fileId)
  } else {
    encodingPreviewViews.delete(fileId)
  }
}

export function isEditorEncodingPreviewView(fileId: string): boolean {
  return encodingPreviewViews.has(fileId)
}

/** Checks live state each call, so views joined or reloaded since the save began count too. */
export function encodingPreviewCheck(
  getState: () => AppState,
  fileId: string,
  viewIds: readonly string[]
): () => boolean {
  return () =>
    [...viewIds, ...editorBufferSiblingViewIds(getState(), fileId)].some((id) =>
      encodingPreviewViews.has(id)
    )
}

/** A refused write, not a discard: Overwrite reports a discard as written. */
export class EncodingPreviewWriteRefused extends Error {}
