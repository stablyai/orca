export type WakaTimeEditorSignalKind = 'edit' | 'cursor' | 'read' | 'focus'

export type WakaTimeEditorSignal = {
  filePath: string
  worktreeId?: string
  lineNumber?: number
  cursorPos?: number
  linesInFile?: number
  language?: string
  kind: WakaTimeEditorSignalKind
}

type EditorSignalListener = (signal: WakaTimeEditorSignal) => void

const listeners = new Set<EditorSignalListener>()

export function emitWakaTimeEditorSignal(signal: WakaTimeEditorSignal): void {
  for (const listener of listeners) {
    listener(signal)
  }
}

export function subscribeWakaTimeEditorSignal(listener: EditorSignalListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
