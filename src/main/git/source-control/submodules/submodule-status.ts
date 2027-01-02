import type { GitStatusEntry, GitStatusResult } from '#shared/git/status/git-status-types'
import { capGitStatusEntries, resolveGitStatusLimit } from '#shared/git/status/git-status-limit'
import { gitChangeListArgs, parseGitChangeList } from '#shared/git/diff/git-change-list'
import { parseNumstat } from '#shared/git/status/git-uncommitted-line-stats'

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
  options: GetStatusOptions & { staged?: boolean; uncommittedOnly?: boolean } = {}
): Promise<GitStatusResult> {
  const submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, submodulePath)
  if (options.uncommittedOnly) {
    return getStatus(submoduleWorktreePath, {
      ...options,
      admissionTier: options.admissionTier ?? 'status',
      includeLineStats: false,
      includeUpstreamStatus: false
    })
  }
  const limit = resolveGitStatusLimit(options.limit)
  const indexOid = await readGitlinkOidFromIndex(worktreePath, submodulePath, options)
  const headOid = options.staged
    ? await readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
    : indexOid
      ? ''
      : await readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
  // Refuse to invoke git inside a folder that is not an indexed (or HEAD, when staged) gitlink.
  if (!indexOid && (!options.staged || !headOid)) {
    return { entries: [], conflictOperation: 'unknown' }
  }
  const [workingResult, fromOid, toOid] = await Promise.all([
    options.staged
      ? Promise.resolve<GitStatusResult>({ entries: [], conflictOperation: 'unknown' })
      : getStatus(submoduleWorktreePath, options),
    Promise.resolve(options.staged ? headOid : indexOid || headOid),
    options.staged
      ? Promise.resolve(indexOid)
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
    let entries = [...rangeEntries]
    const localNetStatus = new Map<string, 'modified' | 'deleted'>()
    for (const entry of workingResult.entries) {
      const index = rangeIndex.get(entry.path)
      const rangeStatus = index === undefined ? undefined : rangeEntries[index].status
      if (
        ((rangeStatus === 'modified' && entry.status === 'modified') ||
          ((rangeStatus === 'modified' || rangeStatus === 'added') &&
            entry.area === 'unstaged' &&
            entry.status === 'deleted')) &&
        entry.conflictStatus !== 'unresolved' &&
        !entry.submodule
      ) {
        localNetStatus.set(entry.path, entry.status)
      }
      if (entry.area === 'staged' || index === undefined) {
        entries.push(entry)
      } else if (entry.conflictStatus === 'unresolved') {
        const { oldPath } = rangeEntries[index]
        entries[index] = oldPath === undefined ? entry : { ...entry, oldPath }
      }
    }
    if (localNetStatus.size > 0) {
      try {
        // The committed delta can be undone by a local edit. Numstat omits identical files.
        const { stdout } = await gitExecFileAsync(
          [
            '-c',
            'diff.autoRefreshIndex=false',
            'diff',
            '--numstat',
            '-z',
            '--no-renames',
            fromOid,
            '--'
          ],
          gitOptionsForWorktree(submoduleWorktreePath, options)
        )
        const stats = parseNumstat(stdout)
        entries = entries.flatMap((entry) => {
          const status = localNetStatus.get(entry.path)
          if (entry.area !== 'unstaged' || status === undefined) {
            return [entry]
          }
          const net = stats.get(entry.path)
          return net ? [{ ...entry, ...net, status }] : []
        })
      } catch (error) {
        if (options.signal?.aborted) {
          throw error
        }
        rangeReadError = describeStatusReadError(error)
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
