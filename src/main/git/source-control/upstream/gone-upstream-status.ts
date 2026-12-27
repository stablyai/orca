import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import { createGitConfigSnapshotRunner } from '../../../../shared/git/commands/git-config-snapshot-runner'
import { tracksOwnBranchOutsideOrigin } from '../../../../shared/git/remotes/git-branch-tracked-remote'
import { getNoGitUpstreamStatus } from '../../../../shared/git/remotes/git-effective-upstream'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import type { StampedGitConfig } from '../input-stamps/stamped-git-config'
import { readStatusStampedGitConfig } from '../status/status-untracked-directories'
import {
  getEffectiveUpstreamStatusCacheKey,
  getEffectiveUpstreamStatusWriteGeneration,
  readCachedEffectiveUpstreamStatus,
  registerEffectiveUpstreamStatusRepoKey,
  rememberEffectiveUpstreamStatus,
  resolveEffectiveUpstreamRepoKey
} from './effective-upstream-status-cache'

type GoneUpstreamRead = { branchName: string; status: GitUpstreamStatus | null }

// Any config edit yields a new config object, so a push setting changed outside Orca is never read stale.
const lastReads = new WeakMap<StampedGitConfig, GoneUpstreamRead>()

/** Answers from config alone when the tracked ref is gone; null when another ref may stand in for it. */
export async function readGoneUpstreamStatus(
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string,
  porcelainStampedConfig: StampedGitConfig | null | undefined,
  options: GitRuntimeOptions,
  bypassCache = false
): Promise<GitUpstreamStatus | null> {
  if (!goneUpstreamName.endsWith(`/${branchName}`)) {
    return null
  }
  const config =
    porcelainStampedConfig === undefined
      ? await readStatusStampedGitConfig(worktreePath, options)
      : porcelainStampedConfig
  if (!config) {
    return readWithoutStamps(worktreePath, branchName, goneUpstreamName, options, bypassCache)
  }
  const lastRead = lastReads.get(config)
  if (lastRead?.branchName === branchName) {
    return lastRead.status
  }
  const status = await resolveGoneUpstreamStatus(
    worktreePath,
    branchName,
    goneUpstreamName,
    options
  )
  lastReads.set(config, { branchName, status })
  return status
}

/** WSL config cannot be stamped, so "no push target" is reused from the timed no-upstream cache. */
async function readWithoutStamps(
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string,
  options: GitRuntimeOptions,
  bypassCache: boolean
): Promise<GitUpstreamStatus | null> {
  const cacheKey = getEffectiveUpstreamStatusCacheKey(
    worktreePath,
    branchName,
    goneUpstreamName,
    true,
    options
  )
  const cached = bypassCache ? undefined : readCachedEffectiveUpstreamStatus(cacheKey, Date.now())
  if (cached) {
    return cached
  }
  const repoKey = await resolveEffectiveUpstreamRepoKey(worktreePath, options)
  const writeGeneration = getEffectiveUpstreamStatusWriteGeneration(cacheKey, repoKey)
  const status = await resolveGoneUpstreamStatus(
    worktreePath,
    branchName,
    goneUpstreamName,
    options
  )
  if (status) {
    registerEffectiveUpstreamStatusRepoKey(cacheKey, repoKey)
    rememberEffectiveUpstreamStatus(cacheKey, status, Date.now(), true, writeGeneration, repoKey)
  }
  return status
}

async function resolveGoneUpstreamStatus(
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string,
  options: GitRuntimeOptions
): Promise<GitUpstreamStatus | null> {
  const runGit = (args: string[]) =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  // Read up front so a failed read rejects instead of being remembered as "no push target".
  const configList = await runGit(['config', '--list', '-z'])
  const runGitWithConfig = createGitConfigSnapshotRunner((args) =>
    args[0] === 'config' ? Promise.resolve(configList) : runGit(args)
  )
  return goneUpstreamName === `origin/${branchName}` ||
    (await tracksOwnBranchOutsideOrigin(runGitWithConfig, branchName))
    ? getNoGitUpstreamStatus(runGitWithConfig, branchName)
    : null
}
