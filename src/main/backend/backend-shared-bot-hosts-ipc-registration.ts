import { BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL } from '#shared/backend/backend-control-lane'
import { registerSharedBotHostsHandlers } from '../ipc/shared-bot-hosts'
import { onSystemResume } from '../power/system-power-lifecycle'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'

export function registerBackendSharedBotHosts({
  runtime,
  store,
  userDataPath,
  coreIpcHost: { registrar },
  lifetime,
  awaitAfterProfileSave
}: Pick<RegisterBackendIpcRowsOptions, 'runtime' | 'store' | 'userDataPath' | 'coreIpcHost'> & {
  lifetime: AbortSignal
  awaitAfterProfileSave: (pending: Promise<void>) => void
}): void {
  lifetime.throwIfAborted()
  const hosts = registerSharedBotHostsHandlers({
    runtime,
    store,
    userDataPath,
    registrar,
    backendLifetime: lifetime,
    isFenced: () => lifetime.aborted,
    onFocus(listener) {
      registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, listener)
      lifetime.addEventListener(
        'abort',
        () => registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, listener),
        { once: true }
      )
    }
  })
  const off = onSystemResume(() => void hosts.refresh())
  lifetime.addEventListener(
    'abort',
    () => {
      off()
      awaitAfterProfileSave(hosts.flushed())
    },
    { once: true }
  )
}
