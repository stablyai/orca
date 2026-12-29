import type { editor, IDisposable } from 'monaco-editor'

const programmaticContentSyncDepthByModelKey = new Map<string, number>()

export function beginProgrammaticContentSync(modelKey: string): void {
  programmaticContentSyncDepthByModelKey.set(
    modelKey,
    (programmaticContentSyncDepthByModelKey.get(modelKey) ?? 0) + 1
  )
}

export function endProgrammaticContentSync(modelKey: string): void {
  const depth = programmaticContentSyncDepthByModelKey.get(modelKey) ?? 0
  if (depth <= 1) {
    programmaticContentSyncDepthByModelKey.delete(modelKey)
    return
  }
  programmaticContentSyncDepthByModelKey.set(modelKey, depth - 1)
}

/** Runs a model sync whose content events no pane may report as user edits. */
export function withProgrammaticContentSync(
  modelKey: string,
  isApplyingRef: { current: boolean },
  run: () => void
): void {
  beginProgrammaticContentSync(modelKey)
  isApplyingRef.current = true
  try {
    run()
  } finally {
    isApplyingRef.current = false
    endProgrammaticContentSync(modelKey)
  }
}

export function isProgrammaticContentSyncInFlight(modelKey: string): boolean {
  return (programmaticContentSyncDepthByModelKey.get(modelKey) ?? 0) > 0
}

/** Calls `listener` after outside text, Undo or Redo changes the editor's model, but not after typing. */
export function onOutsideOrHistoryChange(
  editorInstance: editor.ICodeEditor,
  listener: () => void
): IDisposable {
  return editorInstance.onDidChangeModelContent((event) => {
    const model = editorInstance.getModel()
    if (
      model &&
      (event.isUndoing ||
        event.isRedoing ||
        isProgrammaticContentSyncInFlight(model.uri.toString()))
    ) {
      listener()
    }
  })
}

export function shouldIgnoreMonacoContentChange(args: {
  modelKey: string
  isApplyingProgrammaticContent: boolean
}): boolean {
  const { modelKey, isApplyingProgrammaticContent } = args

  // Every pane sharing a retained model must ignore programmatic update echoes from any sibling.
  return isApplyingProgrammaticContent || isProgrammaticContentSyncInFlight(modelKey)
}

export function resetProgrammaticContentSyncForTests(): void {
  programmaticContentSyncDepthByModelKey.clear()
}
