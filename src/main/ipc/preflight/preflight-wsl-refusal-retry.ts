import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  broadcastWhenRegisteredWslDistroRuns,
  type WslDistrosInUse
} from './wsl-renderer-reask-deferrals'

export {
  broadcastWhenWslDistroRunning,
  PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL
} from './wsl-renderer-reask-deferrals'

/**
 * A background read a stopped distro refused: renderers hear once it runs, so they re-ask (E9).
 * `key` separates readers; `inUse` drops the wait once nothing could show the re-read.
 */
export function broadcastWhenRefusedWslDistroRuns(
  error: unknown,
  options: { key?: string; inUse?: WslDistrosInUse } = {}
): Promise<void> {
  if (error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError) {
    return broadcastWhenRegisteredWslDistroRuns(
      error.distro,
      options.key ?? 'preflight-refused',
      options
    ).catch(() => {})
  }
  return Promise.resolve()
}

/** A refused background check is deferred, not done: renderers re-ask once the distro runs (E9). */
export async function deferRefusedPreflight<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    void broadcastWhenRefusedWslDistroRuns(error)
    throw error
  }
}
