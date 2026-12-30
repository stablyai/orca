import type { PullRequestDiffSnapshot } from '#shared/editor/views/editor-tab-view-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { Repo } from '#shared/repository/repo-types'
import {
  areTaskSourceContextsEqual,
  getTaskSourceCacheScope,
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import type { OpenFile, PullRequestDiffContext, PullRequestFileDiffEntry } from '../types/open-file'
import { qualifyEditorContentId } from './editor-open-owner'

type PullRequestDiffOwner = Pick<
  OpenFile,
  'runtimeEnvironmentId' | 'externalSshTargetId' | 'operationProvenance'
> & {
  runtimeEnvironmentIdExplicit?: boolean
}

function resolveOwnerHostId(owner: PullRequestDiffOwner): ExecutionHostId | null {
  const sshId = owner.externalSshTargetId?.trim() || null
  const envId = owner.runtimeEnvironmentId?.trim() || null
  if (sshId && envId) {
    throw new Error('Ambiguous pull request diff host: both SSH and runtime owners are set.')
  }
  const provenance = owner.operationProvenance
  const rawHostId = provenance?.generation.route.executionHostId
  // Legacy local fallback must not mask cross-host repo twins when no host was specified.
  const provenanceHostId =
    provenance?.ownershipProjection === 'legacy' && rawHostId === LOCAL_EXECUTION_HOST_ID
      ? undefined
      : rawHostId
  if (provenanceHostId != null) {
    const parsed = parseRoutableExecutionHostId(provenanceHostId)
    if (
      !parsed ||
      (sshId && (parsed.kind !== 'ssh' || parsed.targetId !== sshId)) ||
      (envId && (parsed.kind !== 'runtime' || parsed.environmentId !== envId)) ||
      (owner.runtimeEnvironmentIdExplicit &&
        owner.runtimeEnvironmentId === null &&
        parsed.kind === 'runtime')
    ) {
      throw new Error('Invalid or conflicting pull request diff execution host.')
    }
    return parsed.id
  }
  if (sshId) {
    return toSshExecutionHostId(sshId)
  }
  if (envId) {
    return toRuntimeExecutionHostId(envId)
  }
  return owner.runtimeEnvironmentIdExplicit && owner.runtimeEnvironmentId === null
    ? LOCAL_EXECUTION_HOST_ID
    : null
}

/** Preserves an explicit GitHub source; otherwise derives host scope or rejects ambiguous twins. */
export function resolvePullRequestDiffSourceContext(args: {
  pullRequest: Pick<PullRequestDiffContext, 'repoId' | 'repoPath' | 'sourceContext'>
  owner?: PullRequestDiffOwner
  repos?: readonly Repo[]
}): TaskSourceContext | undefined {
  const explicit = args.pullRequest.sourceContext
  if (explicit != null) {
    if (explicit.provider !== 'github' || !parseRoutableExecutionHostId(explicit.hostId)) {
      throw new Error('Pull request diff requires a routable GitHub task source context.')
    }
    return explicit
  }

  const ownerHostId = args.owner ? resolveOwnerHostId(args.owner) : null
  const repoId = args.pullRequest.repoId.trim()
  const repoPath = args.pullRequest.repoPath.trim()
  const matching =
    args.repos?.filter((r) =>
      repoId ? r.id === repoId : Boolean(repoPath && r.path === repoPath)
    ) ?? []

  if (ownerHostId !== null) {
    const hostRepos = matching.filter((r) => getRepoExecutionHostId(r) === ownerHostId)
    if (hostRepos.length === 1) {
      return getTaskPageRepoSourceContext(hostRepos[0], 'github') ?? undefined
    }
    if (ownerHostId !== LOCAL_EXECUTION_HOST_ID && !repoId) {
      throw new Error('Remote pull request diff requires a repository ID or source context.')
    }
    return repoId
      ? (normalizeTaskSourceContext({
          provider: 'github',
          projectId: repoId,
          hostId: ownerHostId,
          repoId
        }) ?? undefined)
      : undefined
  }

  const hosts = new Set(matching.map((r) => getRepoExecutionHostId(r)))
  if (hosts.size > 1) {
    throw new Error('Ambiguous pull request diff across multiple hosts; specify sourceContext.')
  }
  if (matching.length === 1) {
    const repoHostId = getRepoExecutionHostId(matching[0])
    if (!parseRoutableExecutionHostId(repoHostId)) {
      throw new Error('Pull request diff repository has an unroutable execution host.')
    }
    return getTaskPageRepoSourceContext(matching[0], 'github') ?? undefined
  }
  if (hosts.size === 1 && hosts.values().next().value !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('Ambiguous remote pull request diff repository; specify sourceContext.')
  }
  return undefined
}

export function toPullRequestDiffSnapshot(
  entry: PullRequestFileDiffEntry,
  pullRequest: PullRequestDiffContext
): PullRequestDiffSnapshot {
  return {
    provider: pullRequest.provider ?? 'github',
    repoId: pullRequest.repoId,
    repoPath: pullRequest.repoPath,
    ...(pullRequest.sourceContext !== undefined
      ? { sourceContext: pullRequest.sourceContext }
      : {}),
    prNumber: pullRequest.prNumber,
    ...(pullRequest.prRepo !== undefined ? { prRepo: pullRequest.prRepo } : {}),
    baseSha: pullRequest.baseSha,
    headSha: pullRequest.headSha,
    fileStatus: entry.status,
    ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
    ...(entry.isBinary ? { isBinary: true } : {}),
    compareVersion: `${pullRequest.baseSha}:${pullRequest.headSha}`
  }
}

export function buildPullRequestDiffTabKey(
  snapshot: Pick<
    PullRequestDiffSnapshot,
    | 'provider'
    | 'repoId'
    | 'repoPath'
    | 'sourceContext'
    | 'prNumber'
    | 'prRepo'
    | 'baseSha'
    | 'headSha'
  >
): string {
  const repositoryKey = snapshot.repoId ? `repo:${snapshot.repoId}` : `path:${snapshot.repoPath}`
  const sourceKey =
    snapshot.sourceContext?.provider === 'github'
      ? `source:${getTaskSourceCacheScope(snapshot.sourceContext)}`
      : 'source:local'
  const prRepoKey = snapshot.prRepo ? githubRepoIdentityKey(snapshot.prRepo) : ''
  return [
    snapshot.provider,
    repositoryKey,
    sourceKey,
    prRepoKey,
    String(snapshot.prNumber),
    snapshot.baseSha,
    snapshot.headSha
  ]
    .map(encodeURIComponent)
    .join(':')
}

export function buildPullRequestDiffEditorFileId(args: {
  worktreeId: string
  snapshot: Pick<
    PullRequestDiffSnapshot,
    | 'provider'
    | 'repoId'
    | 'repoPath'
    | 'sourceContext'
    | 'prNumber'
    | 'prRepo'
    | 'baseSha'
    | 'headSha'
  >
  relativePath: string
  runtimeEnvironmentId?: string | null
  executionHostId?: string
}): string {
  return qualifyEditorContentId(
    `${args.worktreeId}::diff::pull-request::${buildPullRequestDiffTabKey(args.snapshot)}::${encodeURIComponent(args.relativePath)}`,
    args.runtimeEnvironmentId,
    args.executionHostId
  )
}

export function arePullRequestDiffSnapshotsEqual(
  a: PullRequestDiffSnapshot | undefined,
  b: PullRequestDiffSnapshot | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.provider === b.provider &&
    a.repoId === b.repoId &&
    a.repoPath === b.repoPath &&
    a.prNumber === b.prNumber &&
    a.baseSha === b.baseSha &&
    a.headSha === b.headSha &&
    a.fileStatus === b.fileStatus &&
    a.oldPath === b.oldPath &&
    a.isBinary === b.isBinary &&
    a.compareVersion === b.compareVersion &&
    (a.prRepo ? githubRepoIdentityKey(a.prRepo) : '') ===
      (b.prRepo ? githubRepoIdentityKey(b.prRepo) : '') &&
    areTaskSourceContextsEqual(a.sourceContext, b.sourceContext)
  )
}
