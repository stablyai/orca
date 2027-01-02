import { ipcRenderer } from 'electron'

export function subscribeToIpc(
  channel: string,
  listener: Parameters<typeof ipcRenderer.on>[1]
): () => void {
  ipcRenderer.on(channel, listener)
  return () => {
    // Returning the emitter makes the context bridge copy its listeners into the renderer.
    ipcRenderer.removeListener(channel, listener)
  }
}
