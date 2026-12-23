import { hasErrorCode } from '../../endpoint/identity/daemon-process-inspection'
import { unlinkOwnedDaemonPidFile } from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'

/** Kill the job this launch started once it misses its deadline; it never served, so it owns no terminal. */
export async function killUnreadyMacDaemonJob(
  options: Pick<MacDaemonLaunchOptions, 'userDataPath' | 'runtimeDir' | 'launchNonce' | 'pidPath'>,
  labelSuffix: string | undefined
): Promise<void> {
  const job = await readMacDaemonRecoveryJob(
    options.userDataPath,
    options.runtimeDir,
    PROTOCOL_VERSION,
    labelSuffix
  )
  if (job?.launchNonce !== options.launchNonce) {
    return
  }
  try {
    process.kill(job.pid, 'SIGKILL')
  } catch (error) {
    if (!hasErrorCode(error, 'ESRCH')) {
      throw error
    }
  }
  unlinkOwnedDaemonPidFile(options.pidPath, job.pid, options.launchNonce)
}
