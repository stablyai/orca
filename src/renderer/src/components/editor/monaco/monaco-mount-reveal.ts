import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store'
import { restoreMonacoViewState } from './monaco-view-state-persistence'
import type { MonacoRevealScheduler } from './use-monaco-reveal-scheduler'

export function revealMonacoAfterMount({
  editorInstance,
  fileId,
  filePath,
  viewStateKey,
  viewStateId,
  passiveMirror,
  queueReveal
}: {
  editorInstance: editor.IStandaloneCodeEditor
  fileId: string
  filePath: string
  viewStateKey: string
  viewStateId?: string
  passiveMirror: boolean
  queueReveal: MonacoRevealScheduler['queueReveal']
}): boolean {
  const reveal = passiveMirror ? null : useAppStore.getState().pendingEditorReveal
  // Scope reveal consumption to the destination file, or the previous editor clears it before openFile switches tabs.
  const revealMatchesEditor = reveal?.fileId
    ? reveal.fileId === fileId
    : reveal?.filePath === filePath
  if (
    !reveal ||
    !revealMatchesEditor ||
    (reveal.viewStateId && reveal.viewStateId !== viewStateId)
  ) {
    restoreMonacoViewState(
      editorInstance,
      viewStateKey,
      reveal?.viewStateId && revealMatchesEditor ? () => false : undefined
    )
    return true
  }
  if (reveal.canApply?.() === false) {
    restoreMonacoViewState(editorInstance, viewStateKey, () => false)
    return false
  }
  queueReveal(
    editorInstance,
    reveal.line,
    reveal.column,
    reveal.matchLength,
    () => {
      reveal.onApplied?.()
      if (useAppStore.getState().pendingEditorReveal === reveal) {
        useAppStore.getState().setPendingEditorReveal(null)
      }
    },
    reveal.canApply
      ? () => useAppStore.getState().pendingEditorReveal === reveal && reveal.canApply?.() !== false
      : undefined
  )
  return true
}
