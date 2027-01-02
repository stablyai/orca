import { errorMessage } from '#shared/errors/error-message'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import {
  getRepoSshConnectionId,
  isRepoOnCatalogHost,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { parseWslDistroHold } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { resolveLocalWorkspaceRuntime } from '../../../../workspaces/execution-host/local-project-runtime-resolution'
import { getWorktreeCreationLayout } from '../../../../workspaces/paths/worktree-logic'
import { blockedWslDistroForPath } from '../../../../wsl/filesystem/wsl-path-blocked-distro'
import type { BackgroundStartHold } from '../../../agent-session/records/agent-session-background-start-hold'
import { stoppedDistroRefusal } from '../../../agent-session/records/agent-triggered-start-refusal'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalWorkspaceLaunchScope } from '../../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RuntimeRepoSelector } from '../../../workspaces/catalog/runtime-repo-selector'
import type { ResolvedWorktree } from '../../../workspaces/catalog/runtime-worktree-path-identity'
import { worktreeRemovalTargetHost } from '../../../workspaces/catalog/runtime-worktree-selection'

/** A folder a start touches, with the distro its programs run in. */
export type StartPlace = { path: string; wslDistro: string | undefined }

/** Before anything is created or probed: an agent's start must not boot a stopped distro.
 *  `placed` opens the sentence that names the distro. */
export async function refuseStartInStoppedDistro(
  placed: string,
  places: () => Promise<StartPlace[]>
): Promise<void> {
  const refusal = await stoppedDistroRefusal(placed, () => startHold(places))
  if (refusal) {
    throw new OrchestrationError('wsl_distro_stopped', `${refusal} No effects were applied.`, {
      effectsApplied: false
    })
  }
}

async function startHold(places: () => Promise<StartPlace[]>): Promise<BackgroundStartHold | null> {
  let found: StartPlace[]
  try {
    found = await places()
  } catch (error) {
    // Looking up a place can itself be held. Any other failure the start reports itself.
    return parseWslDistroHold(errorMessage(error))
  }
  for (const { path, wslDistro } of found) {
    const blocked = await blockedWslDistroForPath(path, wslDistro)
    if (blocked) {
      return blocked
    }
  }
  return null
}

export function worktreePlaces(
  runtime: OrcaRuntimeService,
  worktree: Pick<ResolvedWorktree, 'id' | 'path'>
): StartPlace[] {
  const runsIn = runtime.parts.catalog.resolveProjectRuntimeForWorktree(worktree.id)
  return [{ path: worktree.path, wslDistro: distroOf(runsIn) }]
}

export async function workspacePlaces(
  runtime: OrcaRuntimeService,
  selector: string
): Promise<StartPlace[]> {
  return scopePlaces(runtime, await launchScope(runtime, selector))
}

/** The launch scope also knows the floating workspace. `readOnly`: finding the place opens nothing. */
export function launchScope(
  runtime: OrcaRuntimeService,
  selector: string
): Promise<TerminalWorkspaceLaunchScope> {
  return runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(selector, undefined, {
    readOnly: true
  })
}

/** An SSH host's folder can be spelled like a share of this computer. */
export function scopePlaces(
  runtime: OrcaRuntimeService,
  scope: TerminalWorkspaceLaunchScope
): StartPlace[] {
  return scope.connectionId ? [] : worktreePlaces(runtime, scope)
}

/** `split` names the terminal to split. */
export type AgentTerminalTarget = { worktree: string | undefined } | { split: string }

export function refuseTerminalInStoppedDistro(
  runtime: OrcaRuntimeService,
  target: AgentTerminalTarget
): Promise<void> {
  return refuseStartInStoppedDistro('This terminal would run in', async () => {
    if ('worktree' in target) {
      return target.worktree ? workspacePlaces(runtime, target.worktree) : []
    }
    // A handle Orca doesn't know is the split's to refuse.
    const worktreeId = runtime.parts.records.handles.get(target.split)?.worktreeId
    return worktreeId ? workspacePlaces(runtime, `id:${physicalWorkspaceOf(worktreeId)}`) : []
  })
}

export async function creationPlaces(
  runtime: OrcaRuntimeService,
  repoSelector: RuntimeRepoSelector
): Promise<StartPlace[]> {
  const store = runtime.parts.host.requireStore()
  const repo = await runtime.showRepo(repoSelector)
  if (getRepoSshConnectionId(repo)) {
    return []
  }
  const wslDistro = distroOf(resolveLocalWorkspaceRuntime(store, repo, repo.path))
  return [
    { path: repo.path, wslDistro },
    { path: getWorktreeCreationLayout(repo, store.getSettings()).path, wslDistro }
  ]
}

/** Deleting runs Git in the project and reads the checkout. */
export async function removalPlaces(
  runtime: OrcaRuntimeService,
  selector: string,
  hostId: ExecutionHostId | undefined
): Promise<StartPlace[]> {
  // The checkout guard would read the folder, which starts its distro.
  const target = await runtime.parts.workspaces.resolveWorktreeRemovalTarget(selector, hostId, {
    skipCheckoutGuard: true
  })
  const repo = target.owner?.kind === 'resolved' ? target.owner.repo : undefined
  const host = parseExecutionHostId(worktreeRemovalTargetHost(target, hostId))
  if (host?.kind === 'ssh' || (repo && getRepoSshConnectionId(repo))) {
    return []
  }
  const places = worktreePlaces(runtime, target)
  return repo ? [...places, { path: repo.path, wslDistro: undefined }] : places
}

/** The archive script of a folder workspace runs in its folder and is read from its group's. */
export function folderArchivePlaces(runtime: OrcaRuntimeService, folderId: string): StartPlace[] {
  const store = runtime.parts.host.requireStore()
  const folder = store.getFolderWorkspaces().find((entry) => entry.id === folderId)
  const group = store.getProjectGroups().find((entry) => entry.id === folder?.projectGroupId)
  const owner = group && projectGroupHookOwner(group)
  return folder && owner && isRepoOnCatalogHost(owner)
    ? [folder.folderPath, owner.path].map((path) => ({ path, wslDistro: undefined }))
    : []
}

export function distroOf(
  resolution: ProjectExecutionRuntimeResolution | undefined
): string | undefined {
  return resolution?.status === 'resolved' && resolution.runtime.kind === 'wsl'
    ? resolution.runtime.distro
    : undefined
}
