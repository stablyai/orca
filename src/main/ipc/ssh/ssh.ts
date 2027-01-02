import { installSshBridgeBeforeReady, registerSshTerminalHandlers } from './ssh-connect-flow'
import { ipcMain, type BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { registerSshBrowseHandler } from './ssh-browse'
import { submitCredential } from './ssh-passphrase'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  connectionManager,
  registerSshShutdownHandler
} from '../../ssh/application/ssh-application-context'
import { beginSshShutdown } from './ssh-shutdown-drain'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { SSH_APPLICATION_REQUESTS } from '#shared/backend/backend-ssh-ipc-channels'
import { startSshApplication } from '../../ssh/application/ssh-application'
import { setSshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import { createElectronSshDesktopHost } from './ssh-electron-desktop-host'

let currentGetMainWindow: () => BrowserWindow | null = () => null

/** The desktop adapter: Electron IPC and native effects around the SSH application owner. */
export async function registerSshHandlers(
  store: Store,
  getMainWindow: () => BrowserWindow | null,
  runtime?: OrcaRuntimeService,
  hostInitialization?: Promise<void>,
  registrar?: IpcHandleRegistrar
): Promise<{ connectionManager: SshConnectionManager; sshStore: SshConnectionStore }> {
  const handle = registrar
    ? registrar.handle.bind(registrar)
    : (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, listener)
      }
  if (!registrar) {
    // macOS window recreation re-registers handlers; remove old channels to avoid duplicate registration.
    for (const ch of SSH_APPLICATION_REQUESTS) {
      ipcMain.removeHandler(ch)
    }
  }
  currentGetMainWindow = getMainWindow
  const getCurrentMainWindow = (): BrowserWindow | null => currentGetMainWindow()
  registerSshShutdownHandler(beginSshShutdown)
  setSshDesktopHost(createElectronSshDesktopHost(getCurrentMainWindow))
  handle('ssh:submitCredential', (_event, args: { requestId: string; value: string | null }) =>
    submitCredential(args)
  )
  const started = startSshApplication({
    store,
    runtime,
    hostInitialization,
    beforeReady: () => installSshBridgeBeforeReady(store, runtime),
    register: (channel, operation) => handle(channel, (_event, args: unknown) => operation(args))
  })
  const ipcAdapter = {
    handle,
    on: ipcMain.on.bind(ipcMain),
    removeListener: ipcMain.removeListener.bind(ipcMain),
    // Window recreation re-registers the terminal listeners; without this each keystroke is sent twice.
    removeAllListeners: ipcMain.removeAllListeners.bind(ipcMain),
    removeHandler: registrar ? () => {} : ipcMain.removeHandler.bind(ipcMain)
  }
  registerSshBrowseHandler(ipcAdapter, () => connectionManager)
  registerSshTerminalHandlers(ipcAdapter, runtime)

  const result = await started
  if (runtime) {
    const { installDesktopBrowserBridge } = await import('../browser/desktop-browser-bridge-wiring')
    installDesktopBrowserBridge({
      userDataPath: getAppEnvironment().getPath('userData'),
      runtime,
      getMainWindow: getCurrentMainWindow,
      getConnectionManager: () => connectionManager
    })
  }
  return result
}

export function getSshConnectionStore(): SshConnectionStore | null {
  return getSshTargetRegistryStore()
}
