import { maybeSameRemote, remoteKey } from '../../../packages/quibo/src/workers/worker-org'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type {
  QuiboOrgSnapshot,
  QuiboProjectSummary
} from '../../../shared/quibo/control-room-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type OrganisationAppsHost = Pick<
  OrcaRuntimeService,
  'listVisibleRepos' | 'listVisibleProjectHostSetups'
>

const samePath = (left: string, right: string): boolean =>
  normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)

/** A name alone never counts: a wrong match would hand over secrets. */
function isRepoOf({ repo: location }: QuiboProjectSummary, repo: Repo): boolean {
  const remote = remoteKey(repo.gitRemoteIdentity?.remoteUrl ?? '')
  if (location?.remote && remote && maybeSameRemote(location.remote, remote)) {
    return true
  }
  return Boolean(location?.path) && samePath(location?.path ?? '', repo.path)
}

/** Orca project ids of the organisation's apps on this computer; null when its list was not read. */
export function organisationAppIds(
  { online, unread, projects }: Pick<QuiboOrgSnapshot, 'online' | 'unread' | 'projects'>,
  host: OrganisationAppsHost
): string[] | null {
  if (!online || unread?.includes('projects')) {
    return null
  }
  const repoIds = new Set(
    host
      .listVisibleRepos()
      .filter(
        (repo) =>
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          projects.some((project) => isRepoOf(project, repo))
      )
      .map(({ id }) => id)
  )
  return [
    ...new Set(
      host
        .listVisibleProjectHostSetups()
        .filter(
          ({ hostId, repoId }) => hostId === LOCAL_EXECUTION_HOST_ID && repoIds.has(repoId ?? '')
        )
        .map(({ projectId }) => projectId)
    )
  ].sort()
}
