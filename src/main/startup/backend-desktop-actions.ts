import {
  createBackendDesktopCoreCalls,
  type BackendDesktopCoreClient
} from '../ipc/runtime-client/backend-core-calls'
import type { BackendRuntimeControlClient } from '../ipc/runtime-client/backend-runtime-forwarding'
import { registerLazyClipboardHandlers } from '../window/clipboard/lazy-clipboard-ipc-handlers'

export type RegisterBackendDesktopActionsOptions = {
  readonly backend: BackendRuntimeControlClient | null | undefined
  readonly coreCalls?: BackendDesktopCoreClient
}

/** Installs Electron-native desktop IPC groups whose core checks ask the backend via `desktop:core`. */
export function registerBackendDesktopActions(
  options: RegisterBackendDesktopActionsOptions
): () => void {
  const coreCalls = options.coreCalls ?? createBackendDesktopCoreCalls(options.backend)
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
