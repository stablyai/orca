import { constants } from 'node:fs'
import { copyFile, readFile, rename, rm } from 'node:fs/promises'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import { hasErrorCode } from '../../endpoint/identity/daemon-process-inspection'
import { getDaemonArtifactHoldClaimPath } from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'

/** Kill the job this launch started once it misses its deadline; it never served, so it owns no terminal. */
export async function killUnreadyMacDaemonJob(
  options: Pick<MacDaemonLaunchOptions, 'userDataPath' | 'runtimeDir' | 'launchNonce'>,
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
}

/** Daemons publish this record exclusively, so one left by a dead launch would refuse the next. */
export async function removeUnreadyMacDaemonPidFile(
  pidPath: string,
  launchNonce: string
): Promise<void> {
  const isOurs = async (path: string): Promise<boolean> =>
    parseDaemonPidFile(await readFile(path, 'utf8'))?.launchNonce === launchNonce
  try {
    if (!(await isOurs(pidPath))) {
      return
    }
    // Claim, then check again, so a record published in between survives.
    const claimed = getDaemonArtifactHoldClaimPath(pidPath)
    await rename(pidPath, claimed)
    if (!(await isOurs(claimed))) {
      await copyFile(claimed, pidPath, constants.COPYFILE_EXCL)
    }
    await rm(claimed, { force: true })
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      console.warn('[daemon] Could not remove the record of an unready terminal host', error)
    }
  }
}
