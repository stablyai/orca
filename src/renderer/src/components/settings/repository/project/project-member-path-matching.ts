import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForLocalPlatform
} from '../../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export type ProjectMemberSnapshot = {
  projectId: string | null
  members: readonly ProjectMember[]
  repos: readonly Repo[]
  repoHostId: ExecutionHostId
  targetPlatform: NodeJS.Platform | undefined
}

export type ProbedMemberInfo = {
  path: string
  displayName: string
  kind: ProjectMember['kind']
  gitRemoteIdentity?: ProjectMember['gitRemoteIdentity']
}

/** Target-platform comparison key, called once per raw path (WSL UNC normalization is not idempotent). */
export function normalizeMemberPathKey(
  rawPath: string,
  targetPlatform?: NodeJS.Platform | null
): string {
  const platform = targetPlatform ?? (isWindowsAbsolutePathLike(rawPath) ? 'win32' : 'linux')
  return normalizeRuntimePathForLocalPlatform(rawPath, platform)
}

export function buildHostScopedRepoMap(
  repos: readonly Repo[],
  hostId: ExecutionHostId
): Map<string, Repo> {
  const map = new Map<string, Repo>()
  for (const candidate of repos) {
    if (!map.has(candidate.id) || getRepoExecutionHostId(candidate) === hostId) {
      map.set(candidate.id, candidate)
    }
  }
  return map
}

function groupReposById(repos: readonly Repo[]): Map<string, Repo[]> {
  const reposById = new Map<string, Repo[]>()
  for (const repo of repos) {
    reposById.set(repo.id, [...(reposById.get(repo.id) ?? []), repo])
  }
  return reposById
}

const snapshotState = (s: ProjectMemberSnapshot) =>
  buildLinkedMemberState(s.members, s.repos, s.repoHostId, s.targetPlatform)

export function buildLinkedMemberPathKeys(
  members: readonly ProjectMember[],
  repos: readonly Repo[],
  hostId: ExecutionHostId,
  targetPlatform?: NodeJS.Platform | null
): Set<string> {
  const keys = new Set<string>()
  const reposById = groupReposById(repos)
  for (const member of members) {
    const matchingRepos = member.repoId ? (reposById.get(member.repoId) ?? []) : []
    const repoOnHost = matchingRepos.find((r) => getRepoExecutionHostId(r) === hostId)
    if (repoOnHost) {
      keys.add(normalizeMemberPathKey(repoOnHost.path, targetPlatform))
      const sourceMatchesHost =
        member.sourceHostId === hostId ||
        (!member.sourceHostId && (matchingRepos.length <= 1 || hostId === LOCAL_EXECUTION_HOST_ID))
      if (member.sourcePath && sourceMatchesHost) {
        keys.add(normalizeMemberPathKey(member.sourcePath, targetPlatform))
      }
      continue
    }
    if (matchingRepos.length > 0) {
      if (member.sourceHostId === hostId && member.sourcePath) {
        keys.add(normalizeMemberPathKey(member.sourcePath, targetPlatform))
      }
      continue
    }
    const memberHostId = member.sourceHostId ?? LOCAL_EXECUTION_HOST_ID
    if (memberHostId === hostId && member.sourcePath) {
      keys.add(normalizeMemberPathKey(member.sourcePath, targetPlatform))
    }
  }
  return keys
}

export function buildLinkedMemberState(
  members: readonly ProjectMember[],
  repos: readonly Repo[],
  hostId: ExecutionHostId,
  targetPlatform?: NodeJS.Platform | null
): { linkedRepoIds: Set<string>; linkedPaths: Set<string> } {
  const linkedRepoIds = new Set(
    members.map((member) => member.repoId).filter((id): id is string => Boolean(id))
  )
  const linkedPaths = buildLinkedMemberPathKeys(members, repos, hostId, targetPlatform)
  return { linkedRepoIds, linkedPaths }
}

export function isMemberPathLinked(
  linkedPathKeys: ReadonlySet<string>,
  rawPath: string,
  targetPlatform?: NodeJS.Platform | null
): boolean {
  return linkedPathKeys.has(normalizeMemberPathKey(rawPath, targetPlatform))
}

export function findMatchingRepoByPath(
  repos: readonly Repo[],
  hostId: ExecutionHostId,
  rawPath: string,
  targetPlatform?: NodeJS.Platform | null
): Repo | undefined {
  const targetKey = normalizeMemberPathKey(rawPath, targetPlatform)
  return repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === hostId &&
      normalizeMemberPathKey(repo.path, targetPlatform) === targetKey
  )
}

export function filterNewDiscoveredRepos<T extends { path: string }>(
  entries: readonly T[],
  linkedPathKeys: ReadonlySet<string>,
  targetPlatform?: NodeJS.Platform | null
): T[] {
  const seen = new Set(linkedPathKeys)
  const discovered: T[] = []
  for (const entry of entries) {
    const key = normalizeMemberPathKey(entry.path, targetPlatform)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    discovered.push(entry)
  }
  return discovered
}

export function defaultMemberForRepo(repo: Repo): ProjectMember {
  return {
    id: `member_${repo.id}`,
    displayName: repo.displayName,
    kind: isFolderRepo(repo) ? 'folder' : 'git',
    repoId: repo.id,
    sourcePath: repo.path,
    ...(repo.gitRemoteIdentity ? { gitRemoteIdentity: repo.gitRemoteIdentity } : {})
  }
}

export function isSnapshotPathLinked(snapshot: ProjectMemberSnapshot, rawPath: string): boolean {
  return isMemberPathLinked(snapshotState(snapshot).linkedPaths, rawPath, snapshot.targetPlatform)
}

export function buildBrowsedMember(
  snapshot: ProjectMemberSnapshot,
  pickedPath: string,
  probed: ProbedMemberInfo
): ProjectMember | null {
  const current = snapshotState(snapshot)
  if (
    isMemberPathLinked(current.linkedPaths, pickedPath, snapshot.targetPlatform) ||
    isMemberPathLinked(current.linkedPaths, probed.path, snapshot.targetPlatform)
  ) {
    return null
  }
  const matchingRepo = findMatchingRepoByPath(
    snapshot.repos,
    snapshot.repoHostId,
    probed.path,
    snapshot.targetPlatform
  )
  if (matchingRepo && current.linkedRepoIds.has(matchingRepo.id)) {
    return null
  }
  const resolvedRemote = matchingRepo?.gitRemoteIdentity ?? probed.gitRemoteIdentity
  return {
    id: `member_${Date.now()}`,
    displayName: matchingRepo?.displayName ?? probed.displayName,
    kind: probed.kind,
    ...(matchingRepo
      ? { repoId: matchingRepo.id }
      : { sourcePath: probed.path, sourceHostId: snapshot.repoHostId }),
    ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
  }
}

export function selectUnlinkedScanEntries<T extends { path: string; displayName: string }>(
  snapshot: ProjectMemberSnapshot,
  entries: readonly T[]
): { entry: T; matchingRepo?: Repo }[] {
  const scanState = snapshotState(snapshot)
  const discovered = filterNewDiscoveredRepos(
    entries,
    scanState.linkedPaths,
    snapshot.targetPlatform
  )
  const seenRepoIds = new Set(scanState.linkedRepoIds)
  const selected: { entry: T; matchingRepo?: Repo }[] = []
  for (const entry of discovered) {
    const matchingRepo = findMatchingRepoByPath(
      snapshot.repos,
      snapshot.repoHostId,
      entry.path,
      snapshot.targetPlatform
    )
    if (matchingRepo && seenRepoIds.has(matchingRepo.id)) {
      continue
    }
    if (matchingRepo) {
      seenRepoIds.add(matchingRepo.id)
    }
    selected.push({ entry, matchingRepo })
  }
  return selected
}

export type RefreshCandidate<T> = {
  entry: T
  matchingRepo?: Repo
  probed?: ProbedMemberInfo | null
}

export function buildRefreshedMembers<T extends { path: string; displayName: string }>(
  snapshot: ProjectMemberSnapshot,
  candidates: readonly RefreshCandidate<T>[]
): ProjectMember[] {
  const current = snapshotState(snapshot)
  const finalRepoIds = new Set(current.linkedRepoIds)
  const remaining = new Set(
    filterNewDiscoveredRepos(
      candidates.map((item) => item.entry),
      current.linkedPaths,
      snapshot.targetPlatform
    )
  )
  const addedMembers: ProjectMember[] = []
  for (const { entry, probed } of candidates) {
    if (!remaining.has(entry)) {
      continue
    }
    const currentRepo = findMatchingRepoByPath(
      snapshot.repos,
      snapshot.repoHostId,
      entry.path,
      snapshot.targetPlatform
    )
    if (currentRepo && finalRepoIds.has(currentRepo.id)) {
      continue
    }
    if (currentRepo) {
      finalRepoIds.add(currentRepo.id)
    }
    const resolvedRemote = currentRepo?.gitRemoteIdentity ?? probed?.gitRemoteIdentity
    addedMembers.push({
      id: `member_${Date.now()}_${addedMembers.length}`,
      displayName: currentRepo?.displayName ?? probed?.displayName ?? entry.displayName,
      kind: 'git',
      ...(currentRepo
        ? { repoId: currentRepo.id }
        : { sourcePath: entry.path, sourceHostId: snapshot.repoHostId }),
      ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
    })
  }
  return addedMembers
}

export function buildLinkedRepoMember(
  snapshot: ProjectMemberSnapshot,
  candidate: Repo
): ProjectMember | null {
  const current = snapshotState(snapshot)
  if (
    current.linkedRepoIds.has(candidate.id) ||
    isMemberPathLinked(current.linkedPaths, candidate.path, snapshot.targetPlatform)
  ) {
    return null
  }
  return {
    id: `member_${candidate.id}`,
    displayName: candidate.displayName,
    kind: isFolderRepo(candidate) ? 'folder' : 'git',
    repoId: candidate.id,
    ...(candidate.gitRemoteIdentity ? { gitRemoteIdentity: candidate.gitRemoteIdentity } : {})
  }
}

export function withUpdatedMemberDefaults(
  members: readonly ProjectMember[],
  memberId: string,
  updates: { defaultRemote?: string; defaultBaseBranch?: string }
): ProjectMember[] {
  return members.map((entry) =>
    entry.id === memberId
      ? {
          ...entry,
          defaultRemote: updates.defaultRemote || undefined,
          defaultBaseBranch: updates.defaultBaseBranch || undefined
        }
      : entry
  )
}
