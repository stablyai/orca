import { findWslHostDeployment } from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'

/** A WSL host stages a page's files in its distro as Linux paths; this Windows desktop renders the
 *  page and opens them through the distro's share. Null for any other server, which stages files
 *  where its pages open them. Reads the saved host record only: no process, and no wake. */
export function wslHostStagedFilePaths(
  userDataPath: string,
  environmentId: string,
  files: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] | null {
  if (platform !== 'win32') {
    return null
  }
  let distro: string | undefined
  try {
    distro = findWslHostDeployment(userDataPath, environmentId)?.distro
  } catch {
    return null
  }
  const shareDistro = distro
  if (!shareDistro) {
    return null
  }
  return files.map((file) => (file.startsWith('/') ? toWindowsWslPath(file, shareDistro) : file))
}
