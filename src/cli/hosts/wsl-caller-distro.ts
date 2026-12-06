import { parseWslUncPath } from '../../shared/file-access/wsl-paths'

/** The distro a WSL shell ran this Windows CLI from; the bridge keeps it even when /mnt/c makes cwd a drive path. */
export function getWslCallerDistro(cwd = process.env.ORCA_CLI_CWD ?? ''): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  return process.env.ORCA_CLI_WSL_DISTRO?.trim() || parseWslUncPath(cwd)?.distro || null
}

/** A bridged shell on another machine; a WSL shell's bridge sets ORCA_CLI_CWD too, but its files are here. */
export function isForwardedShell(): boolean {
  return Boolean(process.env.ORCA_CLI_CWD) && !getWslCallerDistro()
}
