import { wslAwareSpawn } from '../git/command-runner/host-routing/wsl-aware-spawn'
import { parseWslPath } from '../wsl/filesystem/unc-path-access'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  assertWslBridgePathOnline,
  wslBridgeDistroOfPath
} from '../wsl/host-lifecycle/wsl-bridge-offline'
import { WslSearchUnavailableError } from '#shared/ripgrep/ripgrep-process-availability'
import { bundledRipgrepCommand } from './bundled-ripgrep-path'

type WslAwareSpawnOptions = Parameters<typeof wslAwareSpawn>[2]

export type BundledRipgrepSpawnOptions = Omit<
  WslAwareSpawnOptions,
  'wslDistro' | 'wslShellCommand' | 'useWslLoginShell'
> & {
  cwd: string
}

/**
 * The folder host rg reads for `rootPath`. rg never runs in a WSL distro: a project opened through
 * the bridge (a `\\wsl.localhost` folder, or a drive letter mapped to one) is refused before any
 * probe of its share, which over 9P boots a stopped distro. Only an offline one is told how to
 * leave the bridge. A distro's drive mount (`\\wsl.localhost\<d>\mnt\c\x`) is a Windows folder:
 * host rg reads it as `C:\x`. rg runs with a relative search root, so its output keeps the
 * caller's spelling.
 */
export function bundledRipgrepHostRoot(rootPath: string): string {
  if (process.platform !== 'win32') {
    return rootPath
  }
  assertWslBridgePathOnline(rootPath)
  const bridgeDistro = wslBridgeDistroOfPath(rootPath)
  if (bridgeDistro) {
    throw new WslSearchUnavailableError(bridgeDistro)
  }
  const hostRoot = windowsFsPath(driveMountLetterFolded(rootPath))
  // A share path no drive maps would still route rg into the distro.
  const unmapped = parseWslPath(hostRoot)?.distro
  if (unmapped) {
    throw new WslSearchUnavailableError(unmapped)
  }
  return hostRoot
}

/**
 * The bridge's movable test treats `\\mnt\\C` as a drive mount like `\\mnt\\c` (case-insensitive),
 * but the drive mapping reads only a lowercase letter: fold it here so both agree.
 */
function driveMountLetterFolded(rootPath: string): string {
  return rootPath.replace(
    /^([\\/]{2}(?:[?.][\\/]UNC[\\/])?(?:wsl\.localhost|wsl\$)[\\/][^\\/]+[\\/]mnt[\\/])([A-Z])(?=[\\/]|$)/i,
    (_match, prefix: string, letter: string) => `${prefix}${letter.toLowerCase()}`
  )
}

/** Centralize bundled rg spawning; bare names let Windows execute binaries from the workspace before PATH. */
export function spawnBundledRipgrep(
  args: string[],
  options: BundledRipgrepSpawnOptions
): ReturnType<typeof wslAwareSpawn> {
  // Callers resolve the host root first; this is the backstop against routing into a distro.
  return wslAwareSpawn(bundledRipgrepCommand(), args, {
    ...options,
    cwd: bundledRipgrepHostRoot(options.cwd)
  })
}
