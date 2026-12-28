import {
  parseWslUncPath,
  toWindowsWslUncPath,
  wslUncPathSubject
} from '#shared/file-access/wsl-paths'
import { isWslDistroKnownUnregistered } from '../../wsl/discovery/wsl-distro-registration-check'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'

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
    refsLiveInsideDistro(folder) &&
    (await isWslDistroKnownUnregistered(blocked.distro))
    ? 'gone'
    : 'waiting'
}

/** False for a repository on a Windows drive: its refs outlive the distro. */
function refsLiveInsideDistro({ cwd, wslDistro, gitCommonDir }: CleanupFolder): boolean {
  const distro = parseWslUncPath(cwd)?.distro ?? wslDistro
  return [cwd, gitCommonDir ?? cwd].every((folder) => {
    const share = distro && folder.startsWith('/') ? toWindowsWslUncPath(folder, distro) : folder
    return wslUncPathSubject(share)?.drive === false
  })
}
