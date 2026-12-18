import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import type { Project, ProjectMember } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'

export type MemberStore = {
  getProjects?: Store['getProjects']
  getProjectHostSetups?: Store['getProjectHostSetups']
  getRepos?: Store['getRepos']
  getRepo: Store['getRepo']
}

export function projectForRepo(store: MemberStore, repo: Repo): Project | undefined {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  return setup && store.getProjects?.().find((entry) => entry.id === setup.projectId)
}

export function resolveMemberSource(
  store: MemberStore,
  repo: Repo,
  member: ProjectMember
): { sourcePath: string; linkedRepo?: Repo } {
  const anchorHostId = getRepoExecutionHostId(repo)
  const linkedRepo = member.repoId
    ? (store
        .getRepos?.()
        .find(
          (candidate) =>
            candidate.id === member.repoId && getRepoExecutionHostId(candidate) === anchorHostId
        ) ?? store.getRepo(member.repoId))
    : undefined
  if (member.repoId && !linkedRepo) {
    throw new Error(
      `Project member "${member.displayName}" (${member.repoId}) is not registered on this host`
    )
  }
  if (linkedRepo && getRepoExecutionHostId(linkedRepo) !== anchorHostId) {
    throw new Error(
      `Project member "${member.displayName}" belongs to a different host than "${repo.displayName}"`
    )
  }
  if (!linkedRepo && member.sourcePath && member.sourceHostId !== anchorHostId) {
    throw new Error(`Project member "${member.displayName}" is a disk path not bound to this host`)
  }
  const sourcePath = linkedRepo ? linkedRepo.path : member.sourcePath
  if (!sourcePath) {
    throw new Error(`Project member "${member.displayName}" could not be resolved on this host`)
  }
  return { sourcePath, linkedRepo }
}

// A stale sibling must not block branch lookup for a valid member.
export function resolveProjectGitMember(
  store: MemberStore,
  repo: Repo,
  memberId: string
): { sourcePath: string; linkedRepo?: Repo } | null {
  const member = projectForRepo(store, repo)?.members?.find(
    (entry) => entry.id === memberId && entry.kind === 'git'
  )
  return member ? resolveMemberSource(store, repo, member) : null
}
