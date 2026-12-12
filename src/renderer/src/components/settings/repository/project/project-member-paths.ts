import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function linkedMemberPathKey(hostId: ExecutionHostId, path: string): string {
  return `${hostId}\0${normalizeRuntimePathForComparison(path)}`
}

export function buildLinkedMemberPathKeys(
  members: readonly ProjectMember[],
  repoById: ReadonlyMap<string, Repo>
): Set<string> {
  const keys = new Set<string>()
  for (const member of members) {
    const linkedRepo = member.repoId ? repoById.get(member.repoId) : undefined
    if (linkedRepo) {
      keys.add(linkedMemberPathKey(getRepoExecutionHostId(linkedRepo), linkedRepo.path))
    }
    if (member.sourcePath) {
      const sourceHostId =
        member.sourceHostId ??
        (linkedRepo
          ? getRepoExecutionHostId(linkedRepo)
          : !member.repoId
            ? LOCAL_EXECUTION_HOST_ID
            : null)
      if (sourceHostId !== null) {
        keys.add(linkedMemberPathKey(sourceHostId, member.sourcePath))
      }
    }
  }
  return keys
}

export function resolveProjectNestedScanPath(
  repo: Repo,
  members: readonly ProjectMember[],
  repoHostId: ExecutionHostId = getRepoExecutionHostId(repo)
): string {
  const anchorMember = members.find((member) => member.repoId === repo.id)
  if (!anchorMember?.sourcePath?.trim()) {
    return repo.path
  }
  const sourceHostId = anchorMember.sourceHostId ?? getRepoExecutionHostId(repo)
  return sourceHostId === repoHostId ? anchorMember.sourcePath : repo.path
}
