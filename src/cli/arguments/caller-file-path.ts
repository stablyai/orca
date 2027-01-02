import { homedir } from 'node:os'
import { runProcessSync } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import {
  followLinkBeforeParent,
  resolveCallerLocalPath
} from '#shared/file-access/caller-local-path'
import { toLinuxPath } from '#shared/file-access/wsl-paths'
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import { expandLeadingHomePath } from '../../main/filesystem/home-path-expansion'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'

/** A path flag the caller typed, resolved as its shell would: a WSL shell's Linux path names a distro file. */
export function resolveCallerFilePath(path: string, cwd: string): string {
  const wslDistro = getWslCallerDistro(cwd)
  if (wslDistro) {
    // A WSL shell's ~ is not this process's home.
    return resolveCallerLocalPath(followDistroLink(path, cwd, wslDistro), cwd, wslDistro)
  }
  // expandLeadingHomePath would drop a `..` after ~/.
  const typedPath = path.startsWith('~/')
    ? `${homedir()}/${path.slice(2)}`
    : expandLeadingHomePath(path, homedir())
  return resolveCallerLocalPath(typedPath, cwd, null)
}

/** Windows can't follow a distro's links, so the distro does. */
function followDistroLink(path: string, cwd: string, distro: string): string {
  const typed = path.startsWith('/') ? path : `${toLinuxPath(cwd)}/${path}`
  const followed = followLinkBeforeParent(typed, (folder) => {
    try {
      const { code, stdout } = runProcessSync({
        program: windowsSystem32Binary('wsl.exe'),
        args: buildWslExecArgs(distro, ['realpath', '--', folder]),
        timeoutMs: 5000
      })
      return code === 0 ? stdout.replace(/\n$/, '') : null
    } catch {
      return null
    }
  })
  return followed === typed ? path : followed
}
