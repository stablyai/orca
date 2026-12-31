import {
  parseWslUncPath,
  toWindowsWslUncPath,
  wslUncPathSubject
} from '#shared/file-access/wsl-paths'
import { isWslDistroKnownUnregistered } from '../../../wsl/discovery/wsl-distro-registration-check'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

type CleanupFolder = { cwd: string; wslDistro: string | null; gitCommonDir: string | null }

/** Clean-up is background work: `waiting` must not start the distro, `gone` has no refs left to remove. */
export async function checkpointCleanupDistroState(
  folder: CleanupFolder
): Promise<'ready' | 'waiting' | 'gone'> {
  const blocked = await blockedWslDistroForPath(folder.cwd, folder.wslDistro)
  if (!blocked) {
    return 'ready'
  }
  return blocked.state !== 'offline' &&
    refsLiveInside(blocked.distro, folder) &&
    (await isWslDistroKnownUnregistered(blocked.distro))
    ? 'gone'
    : 'waiting'
}

/**
 * Whether the row itself proves the refs lived in `distro`. Not for a repository on a Windows drive,
 * whose refs outlive it, nor for a mapped letter, which may have led elsewhere when the row was made.
 */
function refsLiveInside(distro: string, { cwd, wslDistro, gitCommonDir }: CleanupFolder): boolean {
  const cwdDistro = parseWslUncPath(cwd)?.distro ?? wslDistro
  return [cwd, gitCommonDir ?? cwd].every((folder) => {
    const share =
      cwdDistro && folder.startsWith('/') ? toWindowsWslUncPath(folder, cwdDistro) : folder
    const subject = wslUncPathSubject(share)
    return subject?.drive === false && subject.distro.toLowerCase() === distro.toLowerCase()
  })
}
