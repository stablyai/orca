import { constants as fsConstants } from 'node:fs'
import { copyFile, readFile, rename, stat, unlink } from 'node:fs/promises'
import { hasErrorCode } from '../endpoint/identity/daemon-process-inspection'
import { getDaemonArtifactHoldClaimPath } from './daemon-spawner'

/** Claim before validation so a concurrent replacement keeps its ownership record. */
export async function claimAndUnlinkDaemonPidFile(
  pidPath: string,
  matches: (contents: string) => boolean
): Promise<boolean> {
  const claimedPath = getDaemonArtifactHoldClaimPath(pidPath)
  try {
    await rename(pidPath, claimedPath)
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
  try {
    if (matches(await readFile(claimedPath, 'utf8'))) {
      await unlink(claimedPath).catch(() => {})
      return true
    }
  } catch {
    // Preserve ownership evidence when validation fails.
  }
  try {
    await copyFile(claimedPath, pidPath, fsConstants.COPYFILE_EXCL)
    await unlink(claimedPath).catch(() => {})
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      const canonicalExists = await stat(pidPath).then(
        () => true,
        () => false
      )
      if (canonicalExists) {
        await unlink(claimedPath).catch(() => {})
      }
    }
  }
  return false
}
