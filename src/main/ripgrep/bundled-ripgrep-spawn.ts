import { wslAwareSpawn } from '../git/command-runner/host-routing/wsl-aware-spawn'
import { parseWslPath } from '../wsl/filesystem/unc-path-access'
import { WslBridgeOfflineError } from '../wsl/host-lifecycle/wsl-bridge-offline'
import { bundledRipgrepCommand } from './bundled-ripgrep-path'

type WslAwareSpawnOptions = Parameters<typeof wslAwareSpawn>[2]

export type BundledRipgrepSpawnOptions = Omit<
  WslAwareSpawnOptions,
  'wslDistro' | 'wslShellCommand' | 'useWslLoginShell' | 'cwdFailureExitCode'
> & {
  cwd: string
}

/**
 * rg runs on the host only. A `\\wsl.localhost` root is a project opened through the retired WSL
 * bridge: it is offline, and rg must neither run in the distro through wsl.exe nor walk the share
 * over 9P (which boots a stopped distro). Call before any probe of the root.
 */
export function assertBundledRipgrepRootOnHost(rootPath: string): void {
  const distro = parseWslPath(rootPath)?.distro
  if (distro) {
    throw new WslBridgeOfflineError(distro)
  }
}

/** Centralize bundled rg spawning; bare names let Windows execute binaries from the workspace before PATH. */
export function spawnBundledRipgrep(
  args: string[],
  options: BundledRipgrepSpawnOptions
): ReturnType<typeof wslAwareSpawn> {
  // A UNC cwd would route the spawn into the distro; callers refuse it first, this is the backstop.
  assertBundledRipgrepRootOnHost(options.cwd)
  return wslAwareSpawn(bundledRipgrepCommand(), args, options)
}
