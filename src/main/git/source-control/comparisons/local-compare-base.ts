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

/** One Git process reads a local branch and its origin copy; null when the branch is unreadable. */
export async function readLocalCompareBase(
  worktreePath: string,
  localRef: string,
  options: GitRuntimeOptions = {}
): Promise<LocalCompareBase | null> {
  const originRef = `refs/remotes/origin/${localRef.slice(LOCAL_BRANCH_PREFIX.length)}`
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'for-each-ref',
        `--format=${EXACT_COMMIT_REF_FOR_EACH_FORMAT}`,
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
  try {
    const { ahead: unpushedCommits } = await rememberCommitPair(
      commitPairDivergences,
      await pairScope,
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
  const localBase = isLocalBranchRef(ref)
    ? await readLocalCompareBase(worktreePath, ref, options)
    : null
  return (
    localBase &&
    resolveLocalCompareBaseOid(
      worktreePath,
      localBase,
      readCommitPairScope(worktreePath, options),
      options
    )
  )
}
