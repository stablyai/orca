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
