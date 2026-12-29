import { ipcMain } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { recordCrashBreadcrumb } from '../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { registerLazyShellHandlers } from '../ipc/register-core-handlers/lazy-setup-ipc-handlers'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendRuntimeControlClient } from '../ipc/runtime-client/backend-runtime-forwarding'
import { registerAppReloadHandler } from '../window/app-reload-ipc'
import { isFullTrustWindowSender } from '../window/app-window-registry'
import { registerLazyClipboardHandlers } from '../window/clipboard/lazy-clipboard-ipc-handlers'
import { markExpectedRendererReload } from './main-window/main-window-lifecycle-flags'

/** Installs Electron-native desktop IPC groups whose core checks ask the backend via `desktop:core`. */
export function registerBackendDesktopActions(
  backend: BackendRuntimeControlClient | null | undefined,
  nativeSettings?: Pick<NativeSettingsProjection, 'getSettings'>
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
  const disposeShell = registerLazyShellHandlers({
    getOpenInApplications: () => nativeSettings?.getSettings().openInApplications,
    getExternalTerminalMode: () => nativeSettings?.getSettings().externalTerminalMode,
    getExternalTerminalCommand: () => nativeSettings?.getSettings().externalTerminalCommand,
    resolveExternalTerminalDirectory: (workspaceId) =>
      coreCalls.resolveExternalTerminalDirectory(workspaceId),
    // The backend owns both the catalog and the live move fence.
    canLaunchExternalTerminal: async (workspaceId, directory) =>
      (await coreCalls.resolveExternalTerminalDirectory(workspaceId)) === directory,
    permitNetworkPaths: async (paths) => {
      try {
        const { allowed } = await coreCalls.permitShellNetworkPaths(paths)
        return allowed.length === paths.length ? allowed : paths.map(() => false)
      } catch {
        return paths.map(() => false)
      }
    },
    getSshTarget: async (connectionId) => {
      try {
        return (await coreCalls.getSshTarget(connectionId)) ?? undefined
      } catch {
        return undefined
      }
    },
    approveUncHost: async (hostKey, persist) => {
      try {
        return (await coreCalls.approveUncHost(hostKey, persist)).approved
      } catch {
        return false
      }
    }
  })
  registerAppReloadHandler(({ ignoreCache, webContentsId }) => {
    if (isFullTrustWindowSender({ id: webContentsId, isDestroyed: () => false })) {
      markExpectedRendererReload(webContentsId)
    }
    recordCrashBreadcrumb('renderer_reload_requested', { ignoreCache })
  })

  return () => {
    disposeClipboard()
    disposeShell()
    ipcMain.removeHandler('app:reload')
  }
}
