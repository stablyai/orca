import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { macDaemonSlots } from './macos-daemon-job-label'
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

/** Frees one of a staged launch's slots when all are occupied; its first choice is tried last. */
export async function recoverBlockingMacDaemonSlot(
  options: MacDaemonLaunchOptions
): Promise<{ suffix: string | undefined } | null> {
  for (const suffix of macDaemonSlots(options.macLaunchdLabelSuffix).toReversed()) {
    if (await recoverBlockingMacDaemonJob(options, suffix)) {
      return { suffix }
    }
  }
  return null
}
