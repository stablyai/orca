import type { GitCommitCompareResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { parseGitRevListFirstParentOid } from '../../../../shared/git/refs/git-rev-list-output'
import { gitHistoryCommitSubject } from '../../../../shared/git/history/git-history-log-parser'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { loadCommitChanges } from './branch-change-entries'
import { resolveRefOid } from './compare-ref-oids'

async function readCommitHeader(
  worktreePath: string,
  commitOid: string,
  options: GitRuntimeOptions
): Promise<{ parentOid: string | null; message?: string }> {
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  try {
    const { stdout } = await gitExecFileAsync(
      ['log', '-1', '--format=%H%x20%P%x00%B', '--no-show-signature', commitOid, '--'],
      gitOptions
    )
    const [header, message = ''] = stdout.split('\0', 2)
    return { parentOid: parseGitRevListFirstParentOid(header), message: message.replace(/\n$/, '') }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // Commit messages are optional. A bounded log read can fail while the diff is still available.
    const { stdout } = await gitExecFileAsync(
      ['rev-list', '--parents', '-n', '1', commitOid],
      gitOptions
    )
    return { parentOid: parseGitRevListFirstParentOid(stdout) }
  }
}

export async function getCommitCompare(
  worktreePath: string,
  commitId: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitCompareResult> {
  let commitOid = ''
  try {
    commitOid = await resolveRefOid(worktreePath, `${commitId}^{commit}`, options)
  } catch {
    return {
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
    }
  }

  const summary = {
    commitOid,
    parentOid: null as string | null,
    compareRef: commitOid.slice(0, 7),
    baseRef: 'empty tree',
    changedFiles: 0,
    status: 'ready' as const
  }

  try {
    const { parentOid: firstParent, message } = await readCommitHeader(
      worktreePath,
      commitOid,
      options
    )
    summary.parentOid = firstParent
    summary.baseRef = firstParent ? firstParent.slice(0, 7) : 'empty tree'

    const entries = await loadCommitChanges(worktreePath, summary.parentOid, commitOid, options)
    summary.changedFiles = entries.length
    return {
      summary,
      entries,
      ...(message === undefined ? {} : { subject: gitHistoryCommitSubject(message), message })
    }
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
