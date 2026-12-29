import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../shared/git/status/git-status-types'
import {
  capGitStatusEntries,
  resolveGitStatusLimit
} from '../../../../shared/git/status/git-status-limit'
import { gitChangeListArgs, parseGitChangeList } from '../../../../shared/git/diff/git-change-list'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GetStatusOptions } from '../status/get-status-options'
import { describeStatusReadError, getStatus } from '../status/status-read'
import { resolveSubmoduleWorktreePath } from './submodule-paths'
import {
  readGitlinkOidFromIndex,
  readGitlinkOidFromTree,
  readWorkingSubmoduleHead
} from './submodule-gitlink-oid'

/** Return submodule-relative entries; the renderer supplies the parent prefix. */
export async function getSubmoduleStatus(
  worktreePath: string,
  submodulePath: string,
  options: GetStatusOptions & { staged?: boolean } = {}
): Promise<GitStatusResult> {
  const submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, submodulePath)
  const limit = resolveGitStatusLimit(options.limit)
  // Read independent inputs concurrently; staged expansion needs HEAD/index only, not inner status.
  const [workingResult, fromOid, toOid] = await Promise.all([
    options.staged
      ? Promise.resolve<GitStatusResult>({ entries: [], conflictOperation: 'unknown' })
      : getStatus(submoduleWorktreePath, options),
    // A clean moved gitlink still needs committed range rows.
    options.staged
      ? readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
      : readGitlinkOidFromIndex(worktreePath, submodulePath, options).then(
          (indexOid) =>
            indexOid || readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
        ),
    options.staged
      ? readGitlinkOidFromIndex(worktreePath, submodulePath, options)
      : readWorkingSubmoduleHead(submoduleWorktreePath, options)
  ])
  if (fromOid && toOid && fromOid !== toOid) {
    let rangeEntries: GitStatusEntry[] = []
    let rangeReadError: string | undefined
    try {
      rangeEntries = await computeSubmoduleRangeEntries(
        submoduleWorktreePath,
        fromOid,
        toOid,
        options
      )
    } catch (error) {
      if (options.signal?.aborted) {
        throw error
      }
      // The gitlink's commit may not be fetched yet; the working rows still count.
      rangeReadError = describeStatusReadError(error)
    }
    if (options.staged) {
      return {
        ...workingResult,
        ...capGitStatusEntries(rangeEntries, limit),
        ...(rangeReadError === undefined ? {} : { readError: rangeReadError })
      }
    }
    const rangeIndex = new Map(rangeEntries.map((entry, index) => [entry.path, index]))
    // A range row already compares against disk. The submodule's index is a separate comparison.
    const entries = [...rangeEntries]
    for (const entry of workingResult.entries) {
      const index = rangeIndex.get(entry.path)
      if (entry.area === 'staged' || index === undefined) {
        entries.push(entry)
      } else if (entry.conflictStatus === 'unresolved') {
        const { oldPath } = rangeEntries[index]
        entries[index] = oldPath === undefined ? entry : { ...entry, oldPath }
      }
    }
    return {
      ...workingResult,
      ...capGitStatusEntries(entries, limit, workingResult),
      ...(rangeReadError === undefined ? {} : { submoduleRangeReadError: rangeReadError })
    }
  }
  if (options.staged) {
    return { ...workingResult, entries: [] }
  }
  return workingResult
}

async function computeSubmoduleRangeEntries(
  submoduleWorktreePath: string,
  fromOid: string,
  toOid: string,
  options: GitRuntimeOptions = {}
): Promise<GitStatusEntry[]> {
  const gitOptions = gitOptionsForWorktree(submoduleWorktreePath, options)
  const { stdout } = await gitExecFileAsync(gitChangeListArgs(fromOid, toOid), gitOptions)
  return parseGitChangeList(stdout).map((entry) => ({ ...entry, area: 'unstaged' }))
}
