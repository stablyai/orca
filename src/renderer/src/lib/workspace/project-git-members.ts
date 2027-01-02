import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project } from '#shared/project/project-types'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { Repo } from '#shared/repository/repo-types'

/** The project a repository belongs to, preferring the workspace's durable project id. */
export function findProjectForRepo(
  projects: readonly Project[] | null | undefined,
  repoId: string | null | undefined,
  projectId?: string | null
): Project | null {
  if (!projects?.length) {
    return null
  }
  if (projectId) {
    const byId = projects.find((project) => project.id === projectId)
    if (byId) {
      return byId
    }
  }
  if (!repoId) {
    return null
  }
  return (
    projects.find((project) => project.id === repoId) ??
    projects.find((project) => project.sourceRepoIds?.includes(repoId)) ??
    projects.find((project) => project.members?.some((member) => member.repoId === repoId)) ??
    null
  )
}

/** Case-insensitive, separator-insensitive key so duplicate Windows checkouts collapse. */
function memberPathKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

/**
 * Git checkouts of a local Git-backed main workspace's project, shaped for the existing
 * repository picker. Members imported from disk can carry only a sourcePath (no repoId), so
 * resolve linked repositories first and fall back to the member's own path on this host.
 * Returns null unless there is at least one other checkout besides the anchor.
 */
export function getMainWorkspaceGitMembers({
  project,
  repositories,
  anchorRepo,
  anchorPath,
  anchorHostId
}: {
  project: Project | null | undefined
  repositories: readonly Repo[]
  anchorRepo: Pick<Repo, 'id' | 'displayName'>
  anchorPath: string
  anchorHostId: string
}): TaskFolderMemberCheckout[] | null {
  const configured = project?.members?.filter((member) => member.kind === 'git') ?? []
  if (!configured.length) {
    return null
  }
  const repoById = new Map(repositories.map((repo) => [repo.id, repo]))
  const byPath = new Map<string, TaskFolderMemberCheckout>()
  const add = (member: TaskFolderMemberCheckout): void => {
    const key = memberPathKey(member.checkoutPath)
    if (!byPath.has(key)) {
      byPath.set(key, member)
    }
  }
  add({
    memberId: `member_${anchorRepo.id}`,
    displayName: anchorRepo.displayName,
    kind: 'git',
    sourcePath: anchorPath,
    checkoutPath: anchorPath,
    relativePath: anchorRepo.displayName,
    repoId: anchorRepo.id
  })
  for (const member of configured) {
    const linked = member.repoId ? repoById.get(member.repoId) : undefined
    const linkedOnHost =
      linked && getRepoExecutionHostId(linked) === anchorHostId ? linked : undefined
    const ownPath =
      !member.sourceHostId || member.sourceHostId === anchorHostId ? member.sourcePath : undefined
    const checkoutPath = linkedOnHost?.path ?? ownPath
    if (!checkoutPath) {
      continue
    }
    if (memberPathKey(checkoutPath) === memberPathKey(anchorPath)) {
      // Keep the synthetic anchor entry, which always names the live workspace checkout.
      continue
    }
    add({
      memberId: member.id,
      displayName: member.displayName,
      kind: 'git',
      sourcePath: member.sourcePath ?? checkoutPath,
      checkoutPath,
      relativePath: member.relativePath ?? member.displayName,
      ...(linkedOnHost ? { repoId: linkedOnHost.id } : {})
    })
  }
  return byPath.size > 1 ? [...byPath.values()] : null
}
