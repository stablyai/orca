import { clearRuntimeMetadataIfOwned } from '../runtime/rpc/server/runtime-metadata'
import type { BackendServiceCleanup } from './service-composition'

/**
 * A leftover endpoint can block the next launch on mirrored WSL. Register before the writers so this
 * runs after they stop, then name the runtime once it exists.
 */
export function registerRuntimeMetadataCleanup(
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): (userDataPath: string, runtimeId: string) => void {
  let clear = (): void => {}
  registerCleanup(({ failed }) => {
    // A failed stop keeps orcad.lock, so the record that explains it stays too.
    if (failed) {
      return
    }
    try {
      clear()
    } catch (error) {
      console.error('[orcad] Failed to clear runtime metadata:', error)
    }
  })
  return (userDataPath, runtimeId) => {
    clear = () => clearRuntimeMetadataIfOwned(userDataPath, process.pid, runtimeId)
  }
}
