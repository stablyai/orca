import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  explainUnregisteredWslDistroRead,
  WslDistroNotInstalledError
} from '../../../wsl/discovery/wsl-distro-unregistered-read'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { isWslDistroStillUsedByProjects } from '../wsl-distro-still-used'

/**
 * The error fs:readDir rethrows. A stopped distro's refusal also asks main to tell renderers once
 * that distro runs, however it starts, so the explorer re-lists instead of keeping "not running".
 * A distro the registry no longer lists never will, so nothing waits for it.
 */
export async function explainRefusedReadDir(
  error: unknown,
  args: { connectionId?: string | null },
  store: RuntimeStore
): Promise<unknown> {
  const explained = await explainUnregisteredWslDistroRead(error, args)
  if (!args.connectionId && !(explained instanceof WslDistroNotInstalledError)) {
    void broadcastWhenRefusedWslDistroRuns(error, {
      key: 'fs-read',
      stillWanted: (distro) => isWslDistroStillUsedByProjects(store, distro)
    })
  }
  return explained
}
