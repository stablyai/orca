import { mainWindowWebContents } from '../../window/app-window-registry'
import { app, ipcMain } from 'electron'
import { runAfterFirstAppWindowPaint } from '../../startup/main-window/first-window-deferral'
import type { Store } from '../../persistence/loading-store/store'
import { registerRuntimeEnvironmentHandlers } from '../runtime-environments/runtime-environments'
import { invalidateRuntimeEnvironmentTransport } from '../../runtime/environments/saved-runtime-environments'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'

export async function registerRuntimeHostHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): Promise<void> {
  const tasks: Promise<void>[] = [
    registerRuntimeEnvironmentHandlers(
      store,
      readDesktopConnectorAccount,
      hostInitialization,
      shouldSkipRemoteLayoutFrame
    )
  ]
  if (process.platform === 'win32' || canCreateWslHostService()) {
    tasks.push(
      import('../wsl/wsl-host-handlers').then(({ registerWslHostHandlers }) =>
        registerWslHostHandlers({
          store,
          hostInitialization,
          registrar: ipcMain,
          hasWindow: () => !!mainWindowWebContents(),
          afterPaint: (task) => runAfterFirstAppWindowPaint(task, 15_000),
          onFocus: (recheck) =>
            app.on('browser-window-focus', () => void recheck().catch(() => {})),
          getUserDataPath: () => app.getPath('userData'),
          invalidateTransport: invalidateRuntimeEnvironmentTransport
        })
      )
    )
  }
  await Promise.all(tasks)
}
