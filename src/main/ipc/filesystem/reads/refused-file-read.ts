import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { wslDistrosInUseBy } from '../wsl-distro-still-used'

/** Runs a file read; a stopped distro's refusal also tells renderers once that distro runs. */
export async function readTellingWhenDistroRuns<T>(
  store: RuntimeStore,
  read: () => Promise<T>
): Promise<T> {
  try {
    return await read()
  } catch (error) {
    void broadcastWhenRefusedWslDistroRuns(error, {
      key: 'fs-read',
      inUse: wslDistrosInUseBy(store)
    })
    throw error
  }
}
