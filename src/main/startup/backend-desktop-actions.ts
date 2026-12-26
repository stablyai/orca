import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendRuntimeControlClient } from '../ipc/runtime-client/backend-runtime-forwarding'
import { registerLazyClipboardHandlers } from '../window/clipboard/lazy-clipboard-ipc-handlers'

/** Installs Electron-native desktop IPC groups whose core checks ask the backend via `desktop:core`. */
export function registerBackendDesktopActions(
  backend: BackendRuntimeControlClient | null | undefined
): () => void {
  const coreCalls = createBackendDesktopCoreCalls(backend)
  const disposeClipboard = registerLazyClipboardHandlers(
    (path) => coreCalls.authorizeLocalPath(path),
    {
      localChatAttachmentStore: async () => ({
        storeFile: (name, bytes) => coreCalls.storeLocalChatAttachment(name, bytes)
      })
    }
  )

  return () => {
    disposeClipboard()
  }
}
