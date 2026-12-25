import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { recoverRetiredMacDaemonJob } from './macos-retired-daemon-recovery'

/** Recover a verified retired service whose occupied label blocks every new launch. */
export async function recoverBlockingMacDaemonJob(
  options: MacDaemonLaunchOptions,
  labelSuffix?: string
): Promise<boolean> {
  if (!options.recovery || options.recovery.isCanceled()) {
    return false
  }
  try {
    return await recoverRetiredMacDaemonJob(
      options.userDataPath,
      options.runtimeDir,
      PROTOCOL_VERSION,
      labelSuffix,
      options.recovery
    )
  } catch (error) {
    console.warn('[daemon] Could not recover the earlier macOS terminal service', error)
    return false
  }
}
