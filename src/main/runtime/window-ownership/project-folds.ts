import type { OrcaRuntimeService } from '../orca-runtime'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import { resolveProjectHostSetupProjection } from '#shared/project/host-setup/project-host-setup-hydration'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import { isNonFloatingWindowClaim } from '#shared/window-ownership/window-claims'
import type { WindowListEntry } from '#shared/window-ownership/window-ownership-contracts'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  projectFoldKeys,
  type ProjectFoldsRequest,
  type ProjectFoldStates
} from '#shared/window-ownership/project-folds'

function currentKeys(
  runtime: OrcaRuntimeService,
  window: WindowListEntry,
  targets: ProjectFoldsRequest['targets']
): (string | null)[] {
  const repos = runtime.listVisibleRepos()
  const claimed = new Set<string>()
  for (const claim of window.claims) {
    if (claim.kind === 'project') {
      claimed.add(getRepoHostIdentityForParts(claim.repoId, claim.hostId))
    } else if (
      claim.kind === 'workspace' &&
      isNonFloatingWindowClaim(claim) &&
      claim.workspaceKey.includes('::')
    ) {
      const repoId = getRepoIdFromWorktreeId(claim.workspaceKey)
      claimed.add(getRepoHostIdentityForParts(repoId, claim.hostId))
    }
  }
  return projectFoldKeys(
    targets,
    window.kind === 'main' ? repos : repos.filter((repo) => claimed.has(getRepoHostIdentity(repo))),
    resolveProjectHostSetupProjection(
      repos,
      runtime.listProjects(),
      runtime.listVisibleProjectHostSetups()
    ),
    getProjectGroupingSettings(runtime.requireStore().getSettings())
  )
}

/** Only the plain payload crosses IPC. The request and its result stay with the catalog owner. */
export class ProjectFoldRequest {
  readonly payload: Omit<ProjectFoldsRequest, 'requestId'>
  private readonly keys: (string | null)[]
  states: ProjectFoldStates = []

  constructor(
    private readonly runtime: OrcaRuntimeService,
    window: WindowListEntry,
    targets: ProjectFoldsRequest['targets'],
    collapsed?: boolean
  ) {
    this.payload = { windowKey: window.windowKey, targets, collapsed }
    this.keys = currentKeys(runtime, window, targets)
    pending.set(this.payload, this)
  }

  confirm(windowKey: string, observed: (string | null)[]): (string | null)[] {
    const window = this.runtime.windowOwnership
      .listWindows()
      .windows.find((entry) => entry.windowKey === windowKey && entry.live && entry.kind !== 'tab')
    if (!window || this.payload.windowKey !== windowKey || observed.length !== this.keys.length) {
      return []
    }
    const current = currentKeys(this.runtime, window, this.payload.targets)
    return current.map((key, i) => (key === this.keys[i] && key === observed[i] ? key : null))
  }
}

const pending = new WeakMap<object, ProjectFoldRequest>()

export function takeProjectFoldRequest(payload: object): ProjectFoldRequest | undefined {
  const request = pending.get(payload)
  pending.delete(payload)
  return request
}
