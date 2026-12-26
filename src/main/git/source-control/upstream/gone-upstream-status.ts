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

type GoneUpstreamRead = { branchName: string; status: GitUpstreamStatus | null }

// Any config edit yields a new config object, so a push setting changed outside Orca is never read stale.
const lastReads = new WeakMap<StampedGitConfig, GoneUpstreamRead>()

/** Answers from config alone when the tracked ref is gone; null when another ref may stand in for it. */
export async function readGoneUpstreamStatus(
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string,
  porcelainStampedConfig: StampedGitConfig | null | undefined,
  options: GitRuntimeOptions
): Promise<GitUpstreamStatus | null> {
  if (!goneUpstreamName.endsWith(`/${branchName}`)) {
    return null
  }
  const config =
    porcelainStampedConfig === undefined
      ? await readStatusStampedGitConfig(worktreePath, options)
      : porcelainStampedConfig
  const lastRead = config && lastReads.get(config)
  if (lastRead?.branchName === branchName) {
    return lastRead.status
  }
  const runGit = (args: string[]) =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  // Read up front so a failed read rejects instead of being remembered as "no push target".
  const configList = await runGit(['config', '--list', '-z'])
  const runGitWithConfig = createGitConfigSnapshotRunner((args) =>
    args[0] === 'config' ? Promise.resolve(configList) : runGit(args)
  )
  const status =
    goneUpstreamName === `origin/${branchName}` ||
    (await tracksOwnBranchOutsideOrigin(runGitWithConfig, branchName))
      ? await getNoGitUpstreamStatus(runGitWithConfig, branchName)
      : null
  if (config) {
    lastReads.set(config, { branchName, status })
  }
  return status
}
