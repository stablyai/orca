import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { loadGitHistoryRefs } from '#shared/git/history/git-history-revisions'
import type {
  GitHistoryExecutor,
  GitHistoryOptions,
  GitHistoryResult
} from '#shared/git/history/git-history-types'
import { loadGitHistoryFromExecutor } from '#shared/git/history/git-history-execution'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withLocalGitCapabilityCacheForExecution } from '../command-runner/host-routing/git-capability-state'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-router'
import { resolveLocalCompareBase } from './comparisons/local-compare-base'

function historyCommands(worktreePath: string, options: GitRuntimeOptions) {
  // A drive-letter checkout may use its project's WSL Git even without an explicit distro.
  const target = routeLocalGitOptions(gitOptionsForWorktree(worktreePath, options))
  const git: GitHistoryExecutor = (args, cwd, stdin) => {
    // A cancelled waiter can resume after another repository finishes the host probe.
    throwIfSignalAborted(target.signal)
    return gitExecFileAsync(args, {
      ...target,
      cwd,
      ...(stdin !== undefined ? { stdin } : {})
    })
  }
  const loadRefs = (query?: string) =>
    waitForPromiseWithSignal(
      withLocalGitCapabilityCacheForExecution(target, (cache) =>
        loadGitHistoryRefs(git, worktreePath, cache, query)
      ),
      target.signal
    )
  return { git, loadRefs }
}

export async function getHistory(
  worktreePath: string,
  options: GitHistoryOptions & GitRuntimeOptions = {}
): Promise<GitHistoryResult> {
  const { git, loadRefs } = historyCommands(worktreePath, options)
  return loadGitHistoryFromExecutor(git, worktreePath, loadRefs, options, (baseRefId) =>
    resolveLocalCompareBase(worktreePath, baseRefId, options)
  )
}

export async function getHistoryRefs(
  worktreePath: string,
  query?: string,
  options: GitRuntimeOptions = {}
) {
  return (await historyCommands(worktreePath, options).loadRefs(query)).slice(0, 1000).map((ref) =>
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
}
