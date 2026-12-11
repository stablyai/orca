import type { IpcRenderer } from 'electron'
import { MAC_SHORTCUT_LAYOUT_CHANNEL } from '../../shared/keybindings/keyboard-layout-events'
import type { MacShortcutLayout } from '../../shared/keybindings/mac-shortcut-layout'

export function subscribeToMacShortcutLayout(
  ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'send'>,
  callback: (layout: MacShortcutLayout) => void
): () => void {
  if (process.platform !== 'darwin') {
    return () => undefined
  }
  callback(null)
  const listener = (_event: Electron.IpcRendererEvent, layout: MacShortcutLayout): void =>
    callback(layout)
  ipc.on(MAC_SHORTCUT_LAYOUT_CHANNEL, listener)
  ipc.send(MAC_SHORTCUT_LAYOUT_CHANNEL)
  return () => ipc.removeListener(MAC_SHORTCUT_LAYOUT_CHANNEL, listener)
}
