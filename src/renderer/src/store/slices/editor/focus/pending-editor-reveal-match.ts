import type { OpenFile } from '../types/open-file'
import type { PendingEditorReveal } from '../types/pending-editor-reveal'

export function matchesPendingEditorReveal(
  reveal: PendingEditorReveal | null,
  file: Pick<OpenFile, 'id' | 'filePath'>,
  viewStateId: string
): reveal is PendingEditorReveal {
  if (!reveal || (reveal.viewStateId && reveal.viewStateId !== viewStateId)) {
    return false
  }
  return reveal.fileId ? reveal.fileId === file.id : reveal.filePath === file.filePath
}
