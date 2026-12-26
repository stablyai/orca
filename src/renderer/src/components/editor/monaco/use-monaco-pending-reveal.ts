import { useEffect, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { modelRevealPosition } from './monaco-reveal-range'
import type { MonacoRevealScheduler } from './use-monaco-reveal-scheduler'

export function useMonacoPendingReveal(params: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>
  contentRef: RefObject<string>
  fileId: string
  viewStateId: string | undefined
  revealLine: number | undefined
  revealColumn: number | undefined
  revealMatchLength: number | undefined
  queueReveal: MonacoRevealScheduler['queueReveal']
}): void {
  const { editorRef, contentRef, fileId, viewStateId } = params
  const { revealLine, revealColumn, revealMatchLength, queueReveal } = params
  const { setPendingEditorReveal } = appStoreActions

  useEffect(() => {
    if (!revealLine || !editorRef.current) {
      return
    }
    const reveal = useAppStore.getState().pendingEditorReveal
    if (reveal?.viewStateId && (reveal.fileId !== fileId || reveal.viewStateId !== viewStateId)) {
      return
    }
    const target = modelRevealPosition(contentRef.current, {
      line: revealLine,
      column: revealColumn ?? 1,
      lfPosition: reveal?.lfPosition
    })
    queueReveal(
      editorRef.current,
      target.line,
      target.column,
      revealMatchLength ?? 0,
      () => {
        reveal?.onApplied?.()
        // Why: a newer request may arrive during the editor-owned reveal frames.
        if (useAppStore.getState().pendingEditorReveal === reveal) {
          setPendingEditorReveal(null)
        }
      },
      reveal?.canApply
        ? () =>
            useAppStore.getState().pendingEditorReveal === reveal && reveal.canApply?.() !== false
        : undefined
    )
  }, [
    editorRef,
    contentRef,
    queueReveal,
    revealLine,
    revealColumn,
    revealMatchLength,
    setPendingEditorReveal,
    fileId,
    viewStateId
  ])
}
