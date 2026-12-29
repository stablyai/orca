import { noteWslMoveAutoMoveLive } from '../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { WSL_HOST_HANDLER_CHANNELS } from '#shared/backend/backend-wsl-ipc-channels'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import type { watchWslHostAgents } from '../ipc/wsl/wsl-host-agent-awake-wiring'
import { noteWslHostsLivePolicyBlock } from '../wsl/host-lifecycle/wsl-host-gate'
import { getWslHostService } from '../wsl/host-lifecycle/wsl-host-service-instance'
import { invalidateRuntimeEnvironmentTransport } from '../runtime/environments/saved-runtime-environments'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'

export function registerBackendWslHosts(
  {
    store,
    userDataPath,
    hostSend,
    coreIpcHost: { registrar },
    registerCleanup
  }: Pick<
    RegisterBackendIpcRowsOptions,
    'store' | 'userDataPath' | 'hostSend' | 'coreIpcHost' | 'registerCleanup'
  >,
  hostInitialization: Promise<void>
): void {
  if (process.platform !== 'win32' && import.meta.env.MODE !== 'e2e') {
    return
  }
  const painted = Promise.withResolvers<void>()
  let disposed = false
  let watcher: ReturnType<typeof watchWslHostAgents> | undefined
  let auto = false
  const active = new Set<string>()
  registrar.on('wsl:desktopState', (_event, shown, watch, acceptsNewWork, cap) => {
    if (typeof cap === 'number' && cap >= 0 && cap <= 100) {
      noteWslMoveAutoMoveLive(cap)
    }
    if (acceptsNewWork === false) {
      noteWslHostsLivePolicyBlock()
    }
    if (shown === true) {
      painted.resolve()
    }
    auto = watch === true
    if (!auto) {
      watcher?.dispose()
      watcher = undefined
      return
    }
    void import('../ipc/wsl/wsl-host-agent-awake-wiring')
      .then(({ watchWslHostAgents }) => {
        if (!disposed && auto) {
          watcher ??= watchWslHostAgents((id, statuses) => {
            if (statuses.length) {
              active.add(id)
            } else if (!active.delete(id)) {
              return
            }
            void hostSend(null, 'wslHosts:awake', [id, statuses])
          })
        }
      })
      .catch((error) => console.warn('[power] Could not watch WSL host agents:', error))
  })

  // Register synchronously, but only a WSL call waits for the host records.
  const handlers = new Map<string, IpcHandleListener>()
  const ready = import('../ipc/wsl/wsl-host-handlers').then(({ registerWslHostHandlers }) =>
    registerWslHostHandlers({
      store,
      getUserDataPath: () => userDataPath,
      invalidateTransport: invalidateRuntimeEnvironmentTransport,
      registrar: { handle: (channel, listener) => handlers.set(channel, listener) },
      hostInitialization,
      broadcast: (channel, payload) => void sendBackendHostPush(hostSend, null, channel, [payload]),
      afterPaint: (task) =>
        void painted.promise.then(() => {
          if (!disposed) {
            task()
          }
        })
    })
  )
  void ready.catch((error) => console.warn('[wsl-hosts] Could not initialize WSL hosts:', error))
  for (const channel of WSL_HOST_HANDLER_CHANNELS) {
    registrar.handle(channel, async (event, ...args) => {
      await ready
      const handler = handlers.get(channel)
      if (!handler || disposed || event.sender.isDestroyed()) {
        throw new Error('WSL host service is unavailable')
      }
      return handler(event, ...args)
    })
  }
  registerCleanup(async () => {
    disposed = true
    watcher?.dispose()
    await ready.catch(() => {})
    await getWslHostService()?.dispose()
  })
}
