import { noteWslMoveAutoMoveLive } from '../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { registerLazyWslDriveProjectHandlers } from '../ipc/wsl/lazy-wsl-drive-project-handlers'
import type { WslMovePorts, WslMoveWindows } from '../ipc/wsl/wsl-move-windows'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { WSL_MOVE_CALLS } from '#shared/backend/backend-wsl-ipc-channels'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import { connectWslMoveHost } from '../ipc/wsl/wsl-move-host-wiring'
import { wslMoveReloadableWindow } from '../ipc/wsl/wsl-move-reloadable-window'
import {
  flushWslMoveProfile,
  setWslMoveWindowFlush
} from '../persistence/moving-wsl-projects/desktop-state/wsl-move-main-rewrite-stores'
import { ensureWslMoveStartupRegistered } from '../persistence/moving-wsl-projects/startup/wsl-move-registration'
import { runGatedWslMoveDesktopRewritePass } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'
import type { installBackendWindowRelays } from './backend-window-relays'
import { backendWslMoveBrowserCookies } from './backend-wsl-startup'

export function registerBackendWslMoves(
  {
    coreIpcHost,
    store,
    runtime,
    services: { rpc },
    userDataPath,
    callHost,
    notifyHost,
    hostSend
  }: RegisterBackendIpcRowsOptions,
  directory: ReturnType<typeof installBackendWindowRelays>['moveWindows']
): void {
  const { registrar, windowSenders } = coreIpcHost
  registrar.on('wsl:desktopState', (_event, _shown, _watch, _acceptsNewWork, cap) => {
    if (typeof cap === 'number' && cap >= 0 && cap <= 100) {
      noteWslMoveAutoMoveLive(cap)
    }
  })
  const handlers = new Map<string, IpcHandleListener>()
  const browser = backendWslMoveBrowserCookies(userDataPath, callHost)
  const windowByKey = (key: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Move ports only use the lifecycle and WebContents methods provided by the relay.
    directory.byKey(key) as ReturnType<WslMoveWindows['mainWindow']>
  const mainWindow = () => windowByKey(MAIN_WINDOW_KEY)
  const send = (channel: string, ...args: unknown[]) =>
    void sendBackendHostPush(hostSend, null, channel, args)
  const install = async () => {
    const { registerWslMoveWiring } = await import('../ipc/wsl/wsl-move-driver-wiring')
    setWslMoveWindowFlush(async () => {
      await flushWslMoveProfile(store)
      runtime.parts.layout.remoteServerLayouts.partitions.overlay.flushOrThrow()
      if ((await callHost({ op: 'markMovePagesOutdated' })) !== true) {
        throw new Error('window_not_saved')
      }
    })
    const ports: WslMovePorts = {
      restart: (_event, reason) =>
        void notifyHost({ op: 'restartToFinishMove', reason, confirmed: true }),
      registrar: {
        handle: (key, handler) => handlers.set(key, handler),
        removeHandler: (key) => handlers.delete(key)
      },
      userDataPath,
      appVersion: () => getAppEnvironment().getVersion(),
      ensureStartup: () => {
        ensureWslMoveStartupRegistered(userDataPath, store, browser)
        return browser
      },
      connectHost: connectWslMoveHost,
      windows: {
        replies: registrar,
        mainWindow,
        isMainWindow: (id) => mainWindow()?.webContents.id === id,
        windowByKey: (key) => windowByKey(key) ?? undefined,
        fullAppWindows: () =>
          directory.all().map(({ row }) => ({ window: windowByKey(row.windowKey)! })),
        sendToMainWindow: send,
        sendToAllFullWindows: (channel, ...args) => {
          if (channel === 'ui:projectMovePause') {
            for (const { window } of directory.all()) {
              window.webContents.send(channel, ...args)
            }
          } else {
            send(channel, ...args)
          }
        },
        presence: async () => {
          const state = await callHost({ op: 'wslMovePresence' }).catch(() => null)
          return state === 'away' || state === 'active' || state === 'resumed'
            ? state
            : 'idle-unreadable'
        },
        reloadableWindow: (contents) => {
          const win = wslMoveReloadableWindow(contents, registrar)
          return {
            ...win,
            reload: () => {
              void callHost({ op: 'reloadForMove', senderId: contents.id })
                .then(() => {
                  if (!contents.isDestroyed()) {
                    windowSenders.emit(contents.id, 'did-finish-load')
                  }
                })
                .catch((error) => console.warn('[wsl-move] Reload failed:', error))
            }
          }
        }
      }
    }
    registerWslMoveWiring(
      store,
      runtime,
      { list: () => rpc.getDeviceRegistry(), settled: () => rpc.pairedDevicesSettled() },
      ports
    )
    registerLazyWslDriveProjectHandlers(store, runtime, ports)
  }
  const ready = directory.loaded.then(install)
  void ready
    .then(() => runGatedWslMoveDesktopRewritePass({ userDataPath }))
    .catch((error) => console.warn('[wsl-move] Window recovery failed:', error))
  for (const channel of WSL_MOVE_CALLS) {
    registrar.handle(channel, async (event, ...args) => {
      if (!handlers.size && (channel === 'wslMove:isRunning' || channel === 'wslMove:cancel')) {
        return false
      }
      await ready
      const handler = handlers.get(channel)
      const sender = resolveBackendSenderWindow(event.sender)
      if (
        !handler ||
        !sender ||
        windowByKey(sender.windowKey)?.webContents.id !== event.sender.id
      ) {
        throw new Error('WSL move window unavailable')
      }
      if (channel === 'wslMoveOrchestrator:sleptPanesReady') {
        return handler({ ...event, sender: windowByKey(sender.windowKey)!.webContents }, ...args)
      }
      return handler(event, ...args)
    })
  }
}
