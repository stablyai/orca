import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'

/** The WSL distro a local repo's CLIs run in on Windows; null for any other source. */
function taskSourceWslDistro(hostId: string, repoPath: string | null | undefined): string | null {
  return hostId === LOCAL_EXECUTION_HOST_ID && repoPath && getRendererAppPlatform() === 'win32'
    ? (parseWslUncPath(repoPath)?.distro ?? null)
    : null
}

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
  return taskSourceWslDistro(hostId, repoPath) ?? hostLabels.get(hostId) ?? fallback
}

type TaskSourceFailure = {
  provider: string
  hostId: string
  hostLabel: string
  repoPath: string | undefined
}

export type TaskSourceFailureRow = {
  provider: string
  hostId: string
  distro: string | null
  label: string
}

/** One row per provider, host and distro: a host's repos fail alike, and the row names no repo. */
export function taskSourceFailureRows(
  failures: readonly TaskSourceFailure[],
  hostLabels: ReadonlyMap<string, string>
): TaskSourceFailureRow[] {
  const rows = new Map<string, TaskSourceFailureRow>()
  for (const { provider, hostId, hostLabel, repoPath } of failures) {
    const distro = taskSourceWslDistro(hostId, repoPath)
    // Windows distro names are case-insensitive: `\\wsl$\ubuntu` is `\\wsl.localhost\Ubuntu`.
    const key = JSON.stringify([provider, hostId, distro?.toLowerCase() ?? null])
    if (!rows.has(key)) {
      const host = distro ?? hostLabels.get(hostId) ?? hostLabel
      rows.set(key, { provider, hostId, distro, label: `${provider} · ${host}` })
    }
  }
  return [...rows.values()]
}

/** A result's host as its source read it: only a repo-backed result names a WSL distro. */
export function taskResultHostLabel(
  result: { sourceContext: { hostId: string }; hostLabel: string; repoPath?: string },
  hostLabels: ReadonlyMap<string, string>
): string {
  const { sourceContext, repoPath, hostLabel } = result
  return taskSourceHostLabel(sourceContext.hostId, repoPath, hostLabels, hostLabel)
}

export function taskSourceFailureLabels(
  failures: readonly TaskSourceFailure[],
  hostLabels: ReadonlyMap<string, string>
): string[] {
  return taskSourceFailureRows(failures, hostLabels).map((row) => row.label)
}
