type FileChosenListener = (fileId: string) => void

const listeners = new Set<FileChosenListener>()

/** Fires when an open file is selected, also when it already was: the store shows no change then. */
export function onEditorFileChosen(listener: FileChosenListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyEditorFileChosen(fileId: string): void {
  for (const listener of listeners) {
    listener(fileId)
  }
}
