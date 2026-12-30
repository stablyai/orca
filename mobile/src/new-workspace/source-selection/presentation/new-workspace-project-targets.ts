import type { Repo } from '../../../../../src/shared/repository/repo-types'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  getProjectProviderIdentity
} from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { getRepoHostIdentity } from '../../../../../src/shared/repository/repo-host-identity'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import { getTranslatedHostContextLabel } from '../../../worktree/row-presentation/worktree-host-context-labels'

type WorkspaceRepo = Pick<Repo, 'id' | 'displayName' | 'path'> &
  Partial<
    Pick<Repo, 'connectionId' | 'executionHostId' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>
  >

export type NewWorkspaceProjectOption<TRepo extends WorkspaceRepo> = {
  id: string
  label: string
  detail?: string
  repo: TRepo
}

export type NewWorkspaceRunTargetOption<TRepo extends WorkspaceRepo> = {
  id: string
  hostId: ExecutionHostId
  label: string
  detail: string
  repo: TRepo
}

function getCheckoutOptionId(repo: WorkspaceRepo): string {
  return `project-checkout:${getRepoHostIdentity(repo)}`
}

/** Same-host checkouts of one project; each gets its own row, as in the desktop's picker. */
function getSameHostCheckoutOptionIds(repos: readonly WorkspaceRepo[]): Set<string> {
  const idsByProjectHost = new Map<string, Set<string>>()
  for (const repo of repos) {
    const key = JSON.stringify([getProjectIdentityKey(repo), getRepoExecutionHostId(repo)])
    const ids = idsByProjectHost.get(key) ?? new Set<string>()
    idsByProjectHost.set(key, ids.add(getCheckoutOptionId(repo)))
  }
  return new Set([...idsByProjectHost.values()].flatMap((ids) => (ids.size > 1 ? [...ids] : [])))
}

export function buildNewWorkspaceProjectOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  preferredHostId?: ExecutionHostId | null,
  t: Translate = translate,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceProjectOption<TRepo>[] {
  const canonicalPreferredHost = preferredHostId ? canonicalExecutionHostId(preferredHostId) : null
  const options = new Map<string, NewWorkspaceProjectOption<TRepo>>()
  const hostIdsByProject = new Map<string, Set<string>>()
  const checkoutOptionIds = getSameHostCheckoutOptionIds(repos)
  for (const repo of repos) {
    const checkoutId = getCheckoutOptionId(repo)
    if (checkoutOptionIds.has(checkoutId)) {
      options.set(checkoutId, { id: checkoutId, label: repo.displayName, repo })
      continue
    }
    const id = getProjectIdentityKey(repo)
    const hostId = getRepoExecutionHostId(repo)
    const hostIds = hostIdsByProject.get(id) ?? new Set<string>()
    hostIds.add(hostId)
    hostIdsByProject.set(id, hostIds)
    const existing = options.get(id)
    if (
      !existing ||
      (canonicalPreferredHost &&
        canonicalExecutionHostId(hostId) === canonicalPreferredHost &&
        canonicalExecutionHostId(getRepoExecutionHostId(existing.repo)) !== canonicalPreferredHost)
    ) {
      options.set(id, {
        id,
        label: repo.displayName,
        repo
      })
    }
  }
  const whereItIs = (repo: TRepo): string => {
    const target = getNewWorkspaceRunTarget(repo, t, null, hostLabelById)
    const isLocal = target.hostId === LOCAL_EXECUTION_HOST_ID
    return isLocal ? target.detail : `${target.label} · ${target.detail}`
  }
  const uses = new Map<string, number>()
  for (const { label } of options.values()) {
    uses.set(label, (uses.get(label) ?? 0) + 1)
  }
  return [...options.values()].map((option) => {
    if (checkoutOptionIds.has(option.id)) {
      return { ...option, detail: whereItIs(option.repo) }
    }
    const providerIdentity = getProjectProviderIdentity(option.repo)
    const providerDetail = providerIdentity
      ? `${providerIdentity.owner}/${providerIdentity.repo}`
      : ''
    const hostCount = hostIdsByProject.get(option.id)?.size ?? 0
    const detail =
      providerDetail ||
      (hostCount > 1
        ? t('newWorkspace.projectTargets.hostsConfigured', '{{count}} hosts configured', {
            count: hostCount
          })
        : (uses.get(option.label) ?? 0) > 1
          ? whereItIs(option.repo)
          : '')
    return detail ? { ...option, detail } : option
  })
}

/** A same-host clone's own row, whose detail names its checkout. */
export function isNewWorkspaceCheckoutOption(option: NewWorkspaceProjectOption<WorkspaceRepo>) {
  return option.id === getCheckoutOptionId(option.repo)
}

/** The picker row for the picked repo: its own checkout row when it has one, else its project's. */
/** getSelectedNewWorkspaceProjectOption's id for many repos, without scanning the options per repo. */
export function newWorkspaceProjectOptionIdLookup(
  options: readonly NewWorkspaceProjectOption<WorkspaceRepo>[]
): (repo: WorkspaceRepo) => string | undefined {
  const ids = new Set(options.map((option) => option.id))
  return (repo) => {
    const checkoutId = getCheckoutOptionId(repo)
    if (ids.has(checkoutId)) {
      return checkoutId
    }
    const projectId = getProjectIdentityKey(repo)
    return ids.has(projectId) ? projectId : undefined
  }
}

export function getSelectedNewWorkspaceProjectOption<TRepo extends WorkspaceRepo>(
  options: readonly NewWorkspaceProjectOption<TRepo>[],
  selectedRepo: TRepo | null
): NewWorkspaceProjectOption<TRepo> | null {
  if (!selectedRepo) {
    return null
  }
  const checkoutId = getCheckoutOptionId(selectedRepo)
  const projectId = getProjectIdentityKey(selectedRepo)
  return (
    options.find((option) => option.id === checkoutId) ??
    options.find((option) => option.id === projectId) ??
    null
  )
}

/** The bare host label, as the desktop's picker shows; this computer's built-in name is translated. */
export function getNewWorkspaceRunTarget(
  repo: WorkspaceRepo,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): {
  hostId: ExecutionHostId
  label: string
  detail: string
} {
  const hostId = getRepoExecutionHostId(repo)
  return {
    hostId,
    label: getTranslatedHostContextLabel(hostId, { hostLabelById, hostPlatform: localPlatform }, t),
    detail: repo.path
  }
}

export function buildNewWorkspaceRunTargetOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  selectedRepo: TRepo | null,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceRunTargetOption<TRepo>[] {
  if (!selectedRepo) {
    return []
  }
  const projectId = getProjectIdentityKey(selectedRepo)
  const options = new Map<string, NewWorkspaceRunTargetOption<TRepo>>()
  for (const repo of repos) {
    if (getProjectIdentityKey(repo) !== projectId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    // A host with several checkouts shows the picked one; the project picker lists the others.
    if (!options.has(hostId) || isSameMobileWorkspaceRepo(repo, selectedRepo)) {
      // Keyed by host: a repo id names one repo per host, so two hosts can share one.
      options.set(hostId, {
        id: hostId,
        ...getNewWorkspaceRunTarget(repo, t, localPlatform, hostLabelById),
        repo
      })
    }
  }
  return [...options.values()]
}
