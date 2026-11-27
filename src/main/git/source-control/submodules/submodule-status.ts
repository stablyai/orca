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
import { gitOptionalLocksDisabledEnv } from '../../command-runner/git-environment/git-process-env'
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
    const { entries: rangeEntries, readError: rangeReadError } = await computeSubmoduleRangeEntries(
      submoduleWorktreePath,
      fromOid,
      toOid,
      options
    )
    // An undiffable range (gitlink commit not fetched yet) must not read as a clean submodule.
    const readError = workingResult.readError ?? rangeReadError
    const errorFields = readError !== undefined ? { readError } : {}
    if (options.staged) {
      return { ...workingResult, ...capGitStatusEntries(rangeEntries, limit), ...errorFields }
    }
    const rangePaths = new Set(rangeEntries.map((entry) => entry.path))
    // Range rows win on overlap so the diff matches getDiff's commit-range route.
    const entries = [
      ...rangeEntries,
      ...workingResult.entries.filter((entry) => !rangePaths.has(entry.path))
    ]
    return {
      ...workingResult,
      ...capGitStatusEntries(entries, limit, workingResult),
      ...errorFields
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
): Promise<{ entries: GitStatusEntry[]; readError?: string }> {
  const gitOptions = {
    ...gitOptionsForWorktree(submoduleWorktreePath, options),
    env: gitOptionalLocksDisabledEnv()
  }
  try {
    const { stdout } = await gitExecFileAsync(gitChangeListArgs(fromOid, toOid), gitOptions)
    return { entries: parseGitChangeList(stdout).map((entry) => ({ ...entry, area: 'unstaged' })) }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return { entries: [], readError: describeStatusReadError(error) }
  }
}
