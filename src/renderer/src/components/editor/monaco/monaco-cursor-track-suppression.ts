import type { editor } from 'monaco-editor'

const suppressionDepth = new WeakMap<editor.IStandaloneCodeEditor, number>()

export function suppressCursorTrack(
  editorInstance: editor.IStandaloneCodeEditor,
  run: () => void
): void {
  suppressionDepth.set(editorInstance, (suppressionDepth.get(editorInstance) ?? 0) + 1)
  try {
    run()
  } finally {
    const depth = (suppressionDepth.get(editorInstance) ?? 1) - 1
    if (depth === 0) {
      suppressionDepth.delete(editorInstance)
    } else {
      suppressionDepth.set(editorInstance, depth)
    }
  }
}

export function isCursorTrackSuppressed(editorInstance: editor.IStandaloneCodeEditor): boolean {
  return suppressionDepth.has(editorInstance)
}
