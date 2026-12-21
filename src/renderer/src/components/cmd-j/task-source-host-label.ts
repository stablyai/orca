import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'

/**
 * The host a task source reads on, as its user knows it. A local repo inside WSL runs its CLIs in
 * that distro, so it is named by the distro rather than the Windows host.
 */
export function taskSourceHostLabel(
  hostId: string,
  repoPath: string | null | undefined,
  hostLabels: ReadonlyMap<string, string>,
  fallback: string = hostId
): string {
  const distro =
    hostId === LOCAL_EXECUTION_HOST_ID && repoPath && getRendererAppPlatform() === 'win32'
      ? parseWslUncPath(repoPath)?.distro
      : undefined
  return distro ?? hostLabels.get(hostId) ?? fallback
}

type TaskSourceFailure = {
  provider: string
  hostId: string
  hostLabel: string
  repoPath: string | undefined
}

/** One row per provider and host: a host's repos fail alike, and the row names no repo. */
export function taskSourceFailureLabels(
  failures: readonly TaskSourceFailure[],
  hostLabels: ReadonlyMap<string, string>
): string[] {
  const labels = failures.map(
    ({ provider, hostId, hostLabel, repoPath }) =>
      `${provider} · ${taskSourceHostLabel(hostId, repoPath, hostLabels, hostLabel)}`
  )
  return [...new Set(labels)]
}

export function taskResultHostLabel(
  result: { sourceContext: { hostId: string }; initialRepoId: string | null; hostLabel: string },
  repoPaths: ReadonlyMap<string, string>,
  hostLabels: ReadonlyMap<string, string>
): string {
  const repoPath = result.initialRepoId ? repoPaths.get(result.initialRepoId) : undefined
  return taskSourceHostLabel(result.sourceContext.hostId, repoPath, hostLabels, result.hostLabel)
}
