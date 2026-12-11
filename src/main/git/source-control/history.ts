import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../shared/concurrency/in-flight-promise-dedupe'
import { resolveWorktreeHostPath } from '../../../shared/git/metadata/git-metadata-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { loadGitHistoryRefs } from '../../../shared/git/history/git-history-revisions'
import type {
  GitHistoryItemRef,
  GitHistoryOptions,
  GitHistoryResult
} from '../../../shared/git/history/git-history-types'
import { loadGitHistoryFromExecutor } from '../../../shared/git/history/git-history-execution'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { gitRuntimeOptionsKey } from './git-runtime-options-cache-key'

const historyReadDedupe = new InFlightPromiseDedupe<GitHistoryResult>()
const historyRefsReadDedupe = new InFlightPromiseDedupe<GitHistoryItemRef[]>()

export async function getHistory(
  worktreePath: string,
  options: GitHistoryOptions & GitRuntimeOptions = {}
): Promise<GitHistoryResult> {
  const run = () =>
    loadGitHistoryFromExecutor(
      (args, cwd, stdin) =>
        gitExecFileAsync(args, {
          ...gitOptionsForWorktree(cwd, options),
          ...(stdin !== undefined ? { stdin } : {})
        }),
      worktreePath,
      options
    )
  if (options.signal) {
    return run()
  }
  const readKey = stableInFlightKey([
    'history',
    worktreePath,
    options.limit ?? null,
    options.skip ?? null,
    options.refs ?? null,
    options.baseRef ?? null,
    options.branchOnly ?? null,
    options.branchListOnly ?? null,
    options.historyToken ?? null,
    ...gitRuntimeOptionsKey(options)
  ])
  return historyReadDedupe.run(readKey, run)
}

export async function getHistoryRefs(
  worktreePath: string,
  query?: string,
  options: GitRuntimeOptions = {}
): Promise<GitHistoryItemRef[]> {
  const run = async () =>
    (
      await loadGitHistoryRefs(
        (args, cwd, stdin) =>
          gitExecFileAsync(args, {
            ...gitOptionsForWorktree(cwd, options),
            ...(stdin !== undefined ? { stdin } : {})
          }),
        worktreePath,
        query
      )
    )
      .slice(0, 1000)
      .map((ref) =>
        ref.worktreePath
          ? {
              ...ref,
              worktreePath:
                resolveWorktreeHostPath(ref.worktreePath, {
                  wslDistro: parseWslUncPath(worktreePath)?.distro ?? options.wslDistro
                }) ?? ref.worktreePath
            }
          : ref
      )
  if (options.signal) {
    return run()
  }
  const readKey = stableInFlightKey([
    'history-refs',
    worktreePath,
    query ?? null,
    ...gitRuntimeOptionsKey(options)
  ])
  return historyRefsReadDedupe.run(readKey, run)
}
