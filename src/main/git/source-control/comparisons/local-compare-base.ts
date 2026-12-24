import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import {
  EXACT_COMMIT_REF_FOR_EACH_FORMAT,
  exactForEachRefPattern,
  parseExactCommitRefLine
} from '../../../../shared/worktree/base-refs/base-ref'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import {
  commitPairDivergences,
  type CommitPairScope,
  readCommitPairScope,
  rememberCommitPair
} from './commit-pair-cache'
import { countCompareDivergence } from './compare-ref-oids'

const LOCAL_BRANCH_PREFIX = 'refs/heads/'

export type LocalCompareBase = { localOid: string; originOid: string | null }

export function isLocalBranchRef(ref: string): boolean {
  return ref.startsWith(LOCAL_BRANCH_PREFIX) && isSafeGitRefName(ref)
}

/**
 * One Git process reads a local branch and its origin copy; null when the branch is unreadable.
 * Without a cache scope, origin is listed only if it contains the local tip, so no count runs per poll.
 */
export async function readLocalCompareBase(
  worktreePath: string,
  localRef: string,
  pairScope: Promise<CommitPairScope | null>,
  options: GitRuntimeOptions = {}
): Promise<LocalCompareBase | null> {
  const originRef = `refs/remotes/origin/${localRef.slice(LOCAL_BRANCH_PREFIX.length)}`
  const containsLocalTip = (await pairScope) === null ? [`--contains=${localRef}`] : []
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'for-each-ref',
        `--format=${EXACT_COMMIT_REF_FOR_EACH_FORMAT}`,
        ...containsLocalTip,
        '--',
        exactForEachRefPattern(localRef),
        exactForEachRefPattern(originRef)
      ],
      gitOptionsForWorktree(worktreePath, options)
    )
    const lines = stdout.split('\n')
    const readOid = (ref: string): string | null =>
      lines.map((line) => parseExactCommitRefLine(line, ref)).find((oid) => oid !== null) ?? null
    const localOid = readOid(localRef)
    return localOid === null ? null : { localOid, originOid: readOid(originRef) }
  } catch {
    return null
  }
}

/** Origin's tip only when the local branch is strictly behind it; unpushed base commits keep the local tip. */
export async function resolveLocalCompareBaseOid(
  worktreePath: string,
  { localOid, originOid }: LocalCompareBase,
  pairScope: Promise<CommitPairScope | null>,
  options: GitRuntimeOptions = {}
): Promise<string> {
  if (originOid === null || originOid === localOid) {
    return localOid
  }
  const scope = await pairScope
  if (scope === null) {
    return originOid
  }
  try {
    const { ahead: unpushedCommits } = await rememberCommitPair(
      commitPairDivergences,
      scope,
      () => readCommitPairScope(worktreePath, options),
      originOid,
      localOid,
      () => countCompareDivergence(worktreePath, originOid, localOid, options)
    )
    return unpushedCommits === 0 ? originOid : localOid
  } catch {
    return localOid
  }
}

/** The commit branch compare uses for a local base; null for any other ref. */
export async function resolveLocalCompareBase(
  worktreePath: string,
  ref: string,
  options: GitRuntimeOptions = {}
): Promise<string | null> {
  if (!isLocalBranchRef(ref)) {
    return null
  }
  const pairScope = readCommitPairScope(worktreePath, options)
  const localBase = await readLocalCompareBase(worktreePath, ref, pairScope, options)
  return localBase && resolveLocalCompareBaseOid(worktreePath, localBase, pairScope, options)
}
