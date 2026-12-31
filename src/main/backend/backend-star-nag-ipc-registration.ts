import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { STAR_NAG_IPC_CHANNELS } from '#shared/feature-education/star-nag/star-nag-channels'
import type { StarNagService, StarNagWindows } from '../star-nag/service'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'

export function registerBackendStarNag(
  { coreIpcHost, services, store, registerCleanup }: RegisterBackendIpcRowsOptions,
  windows: StarNagWindows
): () => void {
  let disposed = false
  let service: StarNagService | undefined
  const ensure = memoizeSuccessfulLoad(async () => {
    const { StarNagService } = await import('../star-nag/service')
    if (disposed) {
      throw new Error('backend_disposed')
    }
    service = new StarNagService(store, services.stats, windows, true)
    service.start()
    return service
  })
  registerLazyBackendIpcGroup(coreIpcHost.registrar, STAR_NAG_IPC_CHANNELS, async (ipc) => {
    const reminder = await ensure()
    reminder.registerIpcHandlers(ipc)
  })
  registerCleanup(() => {
    disposed = true
    service?.stop()
  })
  return () => {
    void ensure().catch((error: unknown) => {
      if (!disposed) {
        console.warn('[star-nag] deferred startup failed:', error)
      }
    })
  }
}
