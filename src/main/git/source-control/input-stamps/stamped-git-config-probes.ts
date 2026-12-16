import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { readStampWithinDeadline, type StampProbes } from './deadline-bounded-stamp'
import { readHostFilesStamp, type WorktreeDiffStamp } from './worktree-diff-stamp'
import { resolveConfigLocations, type ConfigLocations } from './stamped-git-config-parser'

const configStampProbes: StampProbes = new Map()
const configLocationProbes: StampProbes<ConfigLocations> = new Map()

/** The worktree's Git directories, read once while the probe inputs stay unchanged. */
export function readConfigLocations(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<ConfigLocations | null> {
  const probeKey = JSON.stringify([
    worktreePath,
    options.wslDistro ?? '',
    process.env.GIT_DIR ?? '',
    process.env.GIT_COMMON_DIR ?? ''
  ])
  return readStampWithinDeadline(configLocationProbes, probeKey, () =>
    resolveConfigLocations(worktreePath, options)
  )
}

/** The stamp of the config files a read consumed; changes invalidate the cached config. */
export function readConfigFilesStamp(
  scopeKey: string,
  files: readonly string[]
): Promise<WorktreeDiffStamp | null> {
  return readStampWithinDeadline(configStampProbes, JSON.stringify([scopeKey, files]), () =>
    readHostFilesStamp(files)
  )
}

/** True where Node cannot stamp what Git reads: WSL Git uses the distro's files, not the host's. */
export function runsGitInWsl(worktreePath: string, options: GitRuntimeOptions): boolean {
  const routed = routeLocalGitOptions({
    cwd: worktreePath,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
  })
  return Boolean(routed.wslDistro || wslDistroForCommand(worktreePath))
}
