import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'

export function matchesPendingEditorReveal(
  reveal: PendingEditorReveal | null,
  file: Pick<OpenFile, 'id' | 'filePath'>,
  viewStateId: string
): reveal is PendingEditorReveal {
  const sameView = reveal !== null && (!reveal.viewStateId || reveal.viewStateId === viewStateId)
  return sameView && (reveal.fileId ? reveal.fileId === file.id : reveal.filePath === file.filePath)
}
