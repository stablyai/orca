import { lineRevealNeedsSourceView } from '@/components/editor/view-mode/markdown-preview-controls'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'

let latestRevealRequest = 0

/** Advances the shared reveal generation so earlier async openFile calls cannot overwrite newer jumps. */
export function beginPendingEditorRevealRequest(): number {
  latestRevealRequest += 1
  return latestRevealRequest
}

export function scheduleCrossFileEditorReveal(params: {
  opened: string | Promise<string | undefined> | undefined
  filePath: string
  language: string
  line: number
  column: number
  matchLength: number
  setMarkdownViewMode: (fileId: string, mode: 'source') => void
  setPendingEditorReveal: (reveal: PendingEditorReveal | null) => void
  onApplied?: () => void
  onAborted?: () => void
}): void {
  const token = beginPendingEditorRevealRequest()
  const finish = (fileId: string | undefined): void => {
    if (token !== latestRevealRequest || !fileId) {
      params.onAborted?.()
      return
    }
    if (lineRevealNeedsSourceView(params.filePath, params.language)) {
      params.setMarkdownViewMode(fileId, 'source')
    }
    params.setPendingEditorReveal({
      fileId,
      filePath: params.filePath,
      line: params.line,
      column: params.column,
      matchLength: params.matchLength,
      lfPosition: true,
      ...(params.onApplied ? { onApplied: params.onApplied } : {})
    })
  }
  if (typeof params.opened === 'string') {
    finish(params.opened)
  } else if (params.opened) {
    void params.opened.then(finish)
  } else {
    params.onAborted?.()
  }
}
