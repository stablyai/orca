import type { Repo } from '../../../../../src/shared/repository/repo-types'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  getProjectProviderIdentity
} from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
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

export function buildNewWorkspaceProjectOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  preferredHostId?: ExecutionHostId | null,
  t: Translate = translate
): NewWorkspaceProjectOption<TRepo>[] {
  const canonicalPreferredHost = preferredHostId ? canonicalExecutionHostId(preferredHostId) : null
  const options = new Map<string, NewWorkspaceProjectOption<TRepo>>()
  const hostIdsByProject = new Map<string, Set<string>>()
  for (const repo of repos) {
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
  return [...options.values()].map((option) => {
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
        : '')
    return detail ? { ...option, detail } : option
  })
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
  projectId: string | null,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceRunTargetOption<TRepo>[] {
  if (!projectId) {
    return []
  }
  const options = new Map<string, NewWorkspaceRunTargetOption<TRepo>>()
  for (const repo of repos) {
    if (getProjectIdentityKey(repo) !== projectId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    if (!options.has(hostId)) {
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
