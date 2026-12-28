import type { PullRequestDiffSnapshot } from '#shared/editor/views/editor-tab-view-types'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import {
  areTaskSourceContextsEqual,
  getTaskSourceCacheScope
} from '#shared/work-items/task-source-context'
import type { PullRequestDiffContext, PullRequestFileDiffEntry } from '../types/open-file'
import { qualifyEditorContentId } from './editor-open-owner'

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
