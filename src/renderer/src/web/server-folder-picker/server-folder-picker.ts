// A browser can't open the server's folders, so Orca Web asks for one in its own dialog.
import { createListenerSet } from '#shared/collections/listener-set'

export type ServerFolderRequest = {
  runtimeEnvironmentId: string
  initialPath: string
  settle: (path: string | null) => void
}

const listeners = createListenerSet()
let current: ServerFolderRequest | null = null

export const subscribeToServerFolderRequest = listeners.subscribe
export const readServerFolderRequest = (): ServerFolderRequest | null => current

/** Asks for a folder on the server; null when the user cancels, as the desktop's picker answers. */
export function pickServerFolder(
  runtimeEnvironmentId: string,
  initialPath = '~'
): Promise<string | null> {
  // A newer ask takes over the dialog; the one it replaces must not wait forever.
  current?.settle(null)
  return new Promise((resolve) => {
    current = {
      runtimeEnvironmentId,
      initialPath,
      settle: (path) => {
        current = null
        listeners.notify()
        resolve(path)
      }
    }
    listeners.notify()
  })
}
