import { MARKDOWN_PREVIEW_PRELOAD } from '@/components/editor/loading/markdown-preview-preload'
import type { ClosedEditorTabSnapshot, OpenFile } from '../types/open-file'

export function closedEditorFileSnapshot(closedFile: OpenFile): ClosedEditorTabSnapshot {
  const {
    id: _id,
    isDirty: _dirty,
    mirroredFromRuntimeSession: _mirrored,
    [MARKDOWN_PREVIEW_PRELOAD]: _preload,
    ...snap
  } = closedFile
  return snap
}
