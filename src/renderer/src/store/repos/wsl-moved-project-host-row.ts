/**
 * Whether a host row stands for a moved project. Kept apart from wsl-moved-projects.ts so that file
 * stays under the length limit; the rules are exact: the distro's own host, same id or same folder.
 */
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'

/** A host row stands for the moved project on its distro's host: same id, or (re-added under a new id) same folder. */
export function wslMovedProjectMatchesHostRow(
  project: WslMovedProject,
  environments: readonly PublicKnownRuntimeEnvironment[],
  row: { id: string; hostId: string | null | undefined; path: string }
): boolean {
  if (!wslMovedProjectOnHost(project, environments, row.hostId)) {
    return false
  }
  const folder = wslMovedProjectLinuxPath(project)
  return row.id === project.id || (folder !== null && normalizePosixPath(row.path) === folder)
}

/** The moved project a row on a WSL host stands for: its id, on the host of the distro it moved to. */
export function wslMovedProjectOnHost(
  project: WslMovedProject | null,
  environments: readonly PublicKnownRuntimeEnvironment[],
  hostId: string | null | undefined
): WslMovedProject | null {
  const host = project ? parseExecutionHostId(hostId) : null
  if (!project || host?.kind !== 'runtime') {
    return null
  }
  const environment = environments.find((candidate) => candidate.id === host.environmentId)
  return environment &&
    isWslHostRuntimeEnvironment(environment) &&
    environment.orcadDeployment.distro.toLowerCase() === project.distro.toLowerCase()
    ? project
    : null
}

/** The moved project's folder inside its distro; null when its old path names no folder there. */
function wslMovedProjectLinuxPath(project: WslMovedProject): string | null {
  const unc = parseWslUncPath(project.path)
  return unc && unc.distro.toLowerCase() === project.distro.toLowerCase()
    ? normalizePosixPath(unc.linuxPath)
    : null
}

// Linux paths are case-sensitive, so only repeated and trailing slashes are folded.
function normalizePosixPath(path: string): string {
  const collapsed = path.replace(/\/+/g, '/')
  return collapsed.length > 1 ? collapsed.replace(/\/$/, '') : collapsed
}
