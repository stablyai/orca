import {
  isWslUncPath,
  parseWslUncPath,
  toLinuxPath,
  wslUncPathToLinux
} from '../../shared/file-access/wsl-paths'

/** The distro a WSL shell ran this Windows CLI from; the bridge keeps it even when /mnt/c makes cwd a drive path. */
export function getWslCallerDistro(cwd = process.env.ORCA_CLI_CWD ?? ''): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  return process.env.ORCA_CLI_WSL_DISTRO?.trim() || parseWslUncPath(cwd)?.distro || null
}

/** A path this CLI wrote, as a WSL caller opens it through its own mount instead of C:\ or \\wsl.localhost\. */
export function toWslCallerPath(path: string): string {
  const distro = getWslCallerDistro()
  if (!distro) {
    return path
  }
  // Another distro's UNC path names a different Linux file, so it stays as written.
  return wslUncPathToLinux(path, distro) ?? (isWslUncPath(path) ? path : toLinuxPath(path))
}
