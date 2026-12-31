import { homedir } from 'node:os'
import { resolveCallerLocalPath } from '#shared/file-access/caller-local-path'
import { expandLeadingHomePath } from '../../main/filesystem/home-path-expansion'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'

/** A path flag the caller typed, resolved as its shell would: a WSL shell's Linux path names a distro file. */
export function resolveCallerFilePath(path: string, cwd: string): string {
  const wslDistro = getWslCallerDistro(cwd)
  // A WSL shell's ~ is not this process's home.
  const typedPath = wslDistro ? path : expandLeadingHomePath(path, homedir())
  return resolveCallerLocalPath(typedPath, cwd, wslDistro)
}
