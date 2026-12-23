import { maybeSameRemote, remoteKey } from '../../../packages/quibo/src/workers/worker-org'
import { createRemoteReader } from '../../../packages/quibo/src/workers/worker-remotes'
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

const remoteReader = createRemoteReader()

/** Orca names a fork by its `upstream`, which may be the app of another organisation. */
async function ownRemote({ gitRemoteIdentity: identity, path }: Repo): Promise<string | null> {
  if (identity?.remoteName !== 'upstream') {
    return remoteKey(identity?.remoteUrl ?? '')
  }
  const [located] = await remoteReader.projects([{ repo: path, folder: null }])
  return remoteKey(located?.remoteUrl ?? '')
}

/** A name alone never counts: a wrong match would hand over secrets. */
function isRepoOf(
  { repo: location }: QuiboProjectSummary,
  repo: Repo,
  remote: string | null
): boolean {
  if (location?.remote && remote && maybeSameRemote(location.remote, remote)) {
    return true
  }
  return Boolean(location?.path) && samePath(location?.path ?? '', repo.path)
}

/** Orca project ids of the organisation's apps on this computer; null when its list was not read. */
export async function organisationAppIds(
  { online, unread, projects }: Pick<QuiboOrgSnapshot, 'online' | 'unread' | 'projects'>,
  host: OrganisationAppsHost
): Promise<string[] | null> {
  if (!online || unread?.includes('projects')) {
    return null
  }
  const repos = await Promise.all(
    host
      .listVisibleRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(async (repo) => ({ repo, remote: await ownRemote(repo) }))
  )
  const repoIds = new Set(
    repos
      .filter(({ repo, remote }) => projects.some((project) => isRepoOf(project, repo, remote)))
      .map(({ repo }) => repo.id)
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
