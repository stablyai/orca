import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import type { GitRemoteIdentity } from '../../../../../../shared/git/remotes/git-remote-identity'
import type {
  NestedRepoCandidate,
  NestedRepoScanResult
} from '../../../../../../shared/project/groups/project-group-types'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import type { RuntimeHostStatusSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeCapability } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export type RemoteFolderScanAvailability = 'supported' | 'unsupported' | 'offline' | 'checking'
export type StoreRemoteFolderScanAvailability = RemoteFolderScanAvailability | 'needs-probe'

export type RemoteFolderScanStatusEntry = {
  snapshot?: Pick<RuntimeHostStatusSnapshot, 'retired' | 'verification' | 'transport'>
  status?: { capabilities?: readonly string[] } | null
}

export type PreparedFolderScanCandidates = {
  candidates: NestedRepoCandidate[]
  defaultSelectedPaths: Set<string>
  alreadyLinkedCount: number
  independentCount: number
  linkedWorktreeCount: number
  unknownMetadataCount: number
}

export type ProbedMemberMetadata = {
  displayName?: string
  gitRemoteIdentity?: GitRemoteIdentity
  kind?: 'git' | 'folder'
}

export function formatScanCandidateRelativePath(parentPath: string, candidatePath: string): string {
  const relative = relativePathInsideRoot(parentPath, candidatePath)
  return relative && relative.length > 0 ? relative : candidatePath
}

export function resolveRemoteFolderScanAvailabilityFromStatus(
  entry: RemoteFolderScanStatusEntry | undefined,
  capability: RuntimeCapability
): StoreRemoteFolderScanAvailability {
  const snapshot = entry?.snapshot
  if (
    snapshot?.retired ||
    snapshot?.verification === 'blocked' ||
    snapshot?.verification === 'unavailable' ||
    snapshot?.transport === 'disconnected'
  ) {
    return 'offline'
  }
  if (entry?.status) {
    return Array.isArray(entry.status.capabilities) &&
      entry.status.capabilities.includes(capability)
      ? 'supported'
      : 'unsupported'
  }
  if (snapshot?.verification === 'checking' || snapshot?.transport === 'connecting') {
    return 'checking'
  }
  return 'needs-probe'
}

export function collectHostLinkedMemberPaths(args: {
  members: readonly ProjectMember[]
  sameHostRepoById: ReadonlyMap<string, Repo>
  repoHostId: ExecutionHostId
  anchorRepo: Pick<Repo, 'id' | 'path'>
}): Set<string> {
  const paths = new Set<string>()
  for (const member of args.members) {
    if (member.sourceHostId) {
      if (member.sourceHostId === args.repoHostId && member.sourcePath) {
        paths.add(member.sourcePath)
      }
      continue
    }
    if (member.repoId) {
      const sameHostRepo =
        args.sameHostRepoById.get(member.repoId) ??
        (member.repoId === args.anchorRepo.id ? args.anchorRepo : undefined)
      const resolvedPath = sameHostRepo ? (member.sourcePath ?? sameHostRepo.path) : undefined
      if (resolvedPath) {
        paths.add(resolvedPath)
      }
      continue
    }
    if (args.repoHostId === LOCAL_EXECUTION_HOST_ID && member.sourcePath) {
      paths.add(member.sourcePath)
    }
  }
  return paths
}

export function prepareFolderScanCandidates(args: {
  scan: NestedRepoScanResult
  linkedPaths: ReadonlySet<string>
}): PreparedFolderScanCandidates {
  const linkedKeys = new Set(
    [...args.linkedPaths].map((entry) => normalizeRuntimePathForComparison(entry))
  )
  const seenKeys = new Set<string>()
  const independent: NestedRepoCandidate[] = []
  const linkedWorktrees: NestedRepoCandidate[] = []
  const unknownMetadata: NestedRepoCandidate[] = []
  let alreadyLinkedCount = 0

  for (const entry of args.scan.repos) {
    const key = normalizeRuntimePathForComparison(entry.path)
    if (linkedKeys.has(key)) {
      alreadyLinkedCount += 1
      continue
    }
    if (seenKeys.has(key)) {
      continue
    }
    seenKeys.add(key)
    if (entry.isLinkedWorktree) {
      linkedWorktrees.push(entry)
    } else if (entry.gitMetadataUnknown) {
      unknownMetadata.push(entry)
    } else {
      independent.push(entry)
    }
  }

  return {
    candidates: [...independent, ...linkedWorktrees, ...unknownMetadata],
    defaultSelectedPaths: new Set(independent.map((entry) => entry.path)),
    alreadyLinkedCount,
    independentCount: independent.length,
    linkedWorktreeCount: linkedWorktrees.length,
    unknownMetadataCount: unknownMetadata.length
  }
}

export function buildScannedProjectMembers(args: {
  candidates: readonly NestedRepoCandidate[]
  selectedPaths: ReadonlySet<string>
  repos: readonly Repo[]
  repoHostId: ExecutionHostId
  existingLinkedPaths?: ReadonlySet<string>
  probedByPath?: ReadonlyMap<string, ProbedMemberMetadata>
  now?: number
}): ProjectMember[] {
  const sameHostReposByPath = new Map<string, Repo>()
  for (const candidate of args.repos) {
    if (getRepoExecutionHostId(candidate) === args.repoHostId) {
      sameHostReposByPath.set(normalizeRuntimePathForComparison(candidate.path), candidate)
    }
  }
  const existingKeys = new Set(
    [...(args.existingLinkedPaths ?? [])].map((entry) => normalizeRuntimePathForComparison(entry))
  )

  const timestamp = args.now ?? Date.now()
  const members: ProjectMember[] = []

  for (const entry of args.candidates) {
    if (!args.selectedPaths.has(entry.path)) {
      continue
    }
    const normalizedPath = normalizeRuntimePathForComparison(entry.path)
    if (existingKeys.has(normalizedPath)) {
      continue
    }
    existingKeys.add(normalizedPath)
    const matchingRepo = sameHostReposByPath.get(normalizedPath)
    const probed = matchingRepo ? undefined : args.probedByPath?.get(entry.path)
    // Why: the confirmation probe can reveal that a discovered path lost its Git marker.
    if (probed?.kind === 'folder') {
      continue
    }
    const resolvedRemote =
      matchingRepo?.gitRemoteIdentity ?? entry.gitRemoteIdentity ?? probed?.gitRemoteIdentity

    members.push({
      id: `member_${timestamp}_${members.length}`,
      displayName: matchingRepo?.displayName ?? probed?.displayName ?? entry.displayName,
      kind: 'git',
      ...(matchingRepo
        ? { repoId: matchingRepo.id }
        : { sourcePath: entry.path, sourceHostId: args.repoHostId }),
      ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
    })
  }

  return members
}
