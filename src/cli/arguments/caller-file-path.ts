import { homedir } from 'node:os'
import { posix } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { resolveCallerLocalPath } from '#shared/file-access/caller-local-path'
import { resolveRealPathSync } from '#shared/file-access/real-path-sync'
import { toLinuxPath } from '#shared/file-access/wsl-paths'
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import { expandLeadingHomePath } from '../../main/filesystem/home-path-expansion'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'

/** A path flag the caller typed, resolved as its shell would: a WSL shell's Linux path names a distro file. */
export function resolveCallerFilePath(path: string, cwd: string): string {
  const wslDistro = getWslCallerDistro(cwd)
  if (wslDistro) {
    // A WSL shell's ~ is not this process's home.
    const realPath = (folder: string): string | null => realPathInDistro(folder, wslDistro)
    // PowerShell in a \\wsl.localhost folder drops `link/..` as text, so only the bridge's callers follow it.
    const typedPath = process.env.ORCA_CLI_WSL_DISTRO
      ? followLinkBeforeParent(path, cwd, realPath)
      : path
    return resolveCallerLocalPath(typedPath, cwd, wslDistro)
  }
  // expandLeadingHomePath would drop a `..` after ~/.
  const typedPath = path.startsWith('~/')
    ? `${homedir()}/${path.slice(2)}`
    : expandLeadingHomePath(path, homedir())
  return resolveCallerLocalPath(
    process.platform === 'win32'
      ? typedPath
      : followLinkBeforeParent(typedPath, cwd, resolveRealPathSync),
    cwd,
    null
  )
}

/** A link before `..` leads to another folder than the text does, so that folder is read from disk. */
function followLinkBeforeParent(
  path: string,
  cwd: string,
  realPath: (folder: string) => string | null
): string {
  const typed = path.startsWith('/') ? path : `${toLinuxPath(cwd)}/${path}`
  const upward = typed.match(/^(.*\/\.\.)(?:\/(.*))?$/s)
  const folder = upward && realPath(upward[1])
  return folder && folder !== realPath(posix.normalize(upward[1]))
    ? posix.join(folder, upward[2] ?? '')
    : path
}

/** Windows can't follow a distro's links, so the distro does. */
function realPathInDistro(folder: string, distro: string): string | null {
  try {
    const { code, stdout } = runProcessSync({
      program: windowsSystem32Binary('wsl.exe'),
      // No `--`: BusyBox reads it as a file, and the folder always starts with a slash.
      args: buildWslExecArgs(distro, ['realpath', folder]),
      timeoutMs: 5000
    })
    return code === 0 ? stdout.replace(/\n$/, '') : null
  } catch {
    return null
  }
}
