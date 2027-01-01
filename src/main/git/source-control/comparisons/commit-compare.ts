import type { GitCommitCompareResult } from '#shared/git/diff/git-diff-compare-types'
import { parseGitRevListFirstParentOid } from '#shared/git/refs/git-rev-list-output'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isShallowCloneBoundary } from '../../worktrees/checkout/shallow-clone-boundary'
import { loadCommitChanges } from './branch-change-entries'

function isSafeCommitRef(ref: string): boolean {
  return (
    ref.length > 0 &&
    !ref.startsWith('-') &&
    !ref.startsWith('^') &&
    !ref.includes('..') &&
    !/\s/.test(ref)
  )
}

export async function getCommitCompare(
  worktreePath: string,
  commitId: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitCompareResult> {
  const invalidResult = (): GitCommitCompareResult => ({
    summary: {
      commitOid: '',
      parentOid: null,
      compareRef: commitId,
      baseRef: 'parent',
      changedFiles: 0,
      status: 'invalid-commit',
      errorMessage: `Commit ${commitId} could not be resolved in this repository.`
    },
    entries: []
  })
  if (!isSafeCommitRef(commitId)) {
    return invalidResult()
  }

  const execution = gitOptionsForWorktree(worktreePath, options)
  let revListStdout = ''
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'rev-list',
        '--parents',
        '-n',
        '1',
        '--no-walk=unsorted',
        '--end-of-options',
        `${commitId}^{commit}`
      ],
      execution
    )
    revListStdout = stdout
  } catch {
    return invalidResult()
  }

  const commitOid = revListStdout.trim().split(/\s+/)[0] ?? ''
  if (!commitOid) {
    return invalidResult()
  }
  const firstParent = parseGitRevListFirstParentOid(revListStdout)

  const summary = {
    commitOid,
    parentOid: firstParent,
    compareRef: commitOid.slice(0, 7),
    baseRef: firstParent ? firstParent.slice(0, 7) : 'empty tree',
    changedFiles: 0,
    status: 'ready' as const
  }

  try {
    // A shallow boundary hides its parent from `rev-list --parents`; diffing --root marks every file added.
    if (firstParent === null && (await isShallowCloneBoundary(commitOid, execution))) {
      return {
        summary: {
          ...summary,
          baseRef: 'parent',
          status: 'error',
          errorMessage:
            "Can't compare a shallow-clone boundary commit because its parent isn't in local history. Fetch more history first."
        },
        entries: []
      }
    }
    const entries = await loadCommitChanges(worktreePath, summary.parentOid, commitOid, options)
    summary.changedFiles = entries.length
    return { summary, entries }
  } catch (error) {
    return {
      summary: {
        ...summary,
        status: 'error',
        errorMessage: error instanceof Error ? error.message : 'Failed to load commit diff'
      },
      entries: []
    }
  }
}
