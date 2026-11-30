import { constants } from 'node:fs'
import { access, copyFile, readFile, rename, unlink } from 'node:fs/promises'
import { getDaemonArtifactHoldClaimPath } from './daemon-spawner'

export function unlinkOwnedDaemonPidFileAsync(
  pidPath: string,
  expectedPid: number,
  expectedLaunchNonce: string | null
): Promise<boolean> {
  return claimAndUnlinkOwnedFileAsync(pidPath, (content) => {
    try {
      const parsed: unknown = JSON.parse(content.trim())
      if (typeof parsed === 'number') {
        return expectedLaunchNonce === null && parsed === expectedPid
      }
      if (!parsed || typeof parsed !== 'object') {
        return false
      }
      const record = parsed as { pid?: unknown; launchNonce?: unknown }
      if (record.pid !== expectedPid) {
        return false
      }
      return expectedLaunchNonce === null
        ? record.launchNonce === undefined || record.launchNonce === null
        : record.launchNonce === expectedLaunchNonce
    } catch {
      return false
    }
  })
}

export function unlinkDaemonPidFileWhenAsync(
  pidPath: string,
  matches: (content: string) => boolean
): Promise<boolean> {
  return claimAndUnlinkOwnedFileAsync(pidPath, matches)
}

async function claimAndUnlinkOwnedFileAsync(
  filePath: string,
  ownsContent: (content: string) => boolean
): Promise<boolean> {
  const claimedPath = getDaemonArtifactHoldClaimPath(filePath)
  try {
    await rename(filePath, claimedPath)
  } catch {
    return false
  }
  try {
    if (ownsContent(await readFile(claimedPath, 'utf8'))) {
      await unlink(claimedPath)
      return true
    }
  } catch {
    // Preserve ownership evidence when validation fails.
  }

  let restoredOrReplaced = false
  try {
    await copyFile(claimedPath, filePath, constants.COPYFILE_EXCL)
    restoredOrReplaced = true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      restoredOrReplaced = await access(filePath).then(
        () => true,
        () => false
      )
    }
  }
  if (restoredOrReplaced) {
    await unlink(claimedPath).catch(() => {})
  }
  return false
}
