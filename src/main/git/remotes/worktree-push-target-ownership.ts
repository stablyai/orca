import { getGitCurrentBranchNameStrict } from '#shared/git/refs/git-current-branch'
import { getPublishTargetDisplayName } from '#shared/git/remotes/git-publish-target-status'
import { canonicalHostedReviewBranchIdentity } from '#shared/worktree/hosted-review/hosted-review-links'
import type { GitPushTarget } from '#shared/worktree/types'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { escapeRegex } from '#shared/text/regex-escaping'

export function pushTargetWithLocalBranch(
  pushTarget: GitPushTarget,
  branchName: string
): GitPushTarget {
  const normalized = canonicalHostedReviewBranchIdentity(branchName)
  return normalized && pushTarget.localBranchName !== normalized
    ? { ...pushTarget, localBranchName: normalized }
    : pushTarget
}

// Match only what PR creation generates: the head name or its collision suffix (`-2`, `-3`, ...).
function matchesLegacyPushTargetBranch(currentBranch: string, targetBranchName: string): boolean {
  if (currentBranch === targetBranchName) {
    return true
  }
  const prefix = `${targetBranchName}-`
  return (
    currentBranch.startsWith(prefix) &&
    /^(?:[2-9]|[1-9]\d+)$/.test(currentBranch.slice(prefix.length))
  )
}

/** Pure ownership check when `branch` and `upstreamName` were already read from git status. */
export function doesBranchOwnPushTargetSync(args: {
  currentBranch: string | undefined
  upstreamName?: string
  pushTarget: GitPushTarget
}): boolean {
  const branch = args.currentBranch ? canonicalHostedReviewBranchIdentity(args.currentBranch) : ''
  if (!branch) {
    return false
  }
  if (args.pushTarget.localBranchName) {
    return branch === canonicalHostedReviewBranchIdentity(args.pushTarget.localBranchName)
  }
  if (args.upstreamName) {
    return (
      args.upstreamName.replace(/^remotes\//, '') === getPublishTargetDisplayName(args.pushTarget)
    )
  }
  return matchesLegacyPushTargetBranch(branch, args.pushTarget.branchName)
}

async function readConfiguredBranchUpstream(
  worktreePath: string,
  branchName: string,
  options: GitRuntimeOptions
): Promise<{ remote: string; merge: string } | null> {
  const pattern = `^branch\\.${escapeRegex(branchName)}\\.(remote|merge)$`
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--null', '--get-regexp', pattern],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    let remote = ''
    let merge = ''
    for (const record of stdout.split('\0')) {
      const newlineIndex = record.indexOf('\n')
      if (newlineIndex === -1) {
        continue
      }
      const key = record.slice(0, newlineIndex)
      const value = record.slice(newlineIndex + 1).trim()
      if (key.endsWith('.remote')) {
        remote = value
      } else if (key.endsWith('.merge')) {
        merge = value
      }
    }
    return remote && merge ? { remote, merge } : null
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return null
    }
    throw error
  }
}

/** Return the stored `pushTarget` only while the live checked-out branch still owns it. */
export async function resolveDefaultWorktreePushTarget(
  worktreePath: string,
  pushTarget: GitPushTarget | undefined,
  options: GitRuntimeOptions = {}
): Promise<{ pushTarget: GitPushTarget | undefined; currentBranch: string | null }> {
  if (!pushTarget) {
    return { pushTarget: undefined, currentBranch: null }
  }
  const currentBranch = await getGitCurrentBranchNameStrict((args) =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  )
  if (!currentBranch) {
    return { pushTarget: undefined, currentBranch: null }
  }
  if (pushTarget.localBranchName) {
    return canonicalHostedReviewBranchIdentity(currentBranch) ===
      canonicalHostedReviewBranchIdentity(pushTarget.localBranchName)
      ? { pushTarget, currentBranch }
      : { pushTarget: undefined, currentBranch }
  }
  const configured = await readConfiguredBranchUpstream(worktreePath, currentBranch, options)
  if (configured) {
    const matches =
      // The branch names the fork's URL until its remote is set up.
      [pushTarget.remoteName, pushTarget.remoteUrl].includes(configured.remote) &&
      configured.merge === `refs/heads/${pushTarget.branchName}`
    return matches ? { pushTarget, currentBranch } : { pushTarget: undefined, currentBranch }
  }
  return matchesLegacyPushTargetBranch(currentBranch, pushTarget.branchName)
    ? { pushTarget, currentBranch }
    : { pushTarget: undefined, currentBranch }
}

/** Run right before commits move: the caller's target can predate a branch switch. */
export async function assertBranchOwnsPushTarget(
  worktreePath: string,
  { remoteName, branchName, localBranchName, formerBranchTip }: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<void> {
  // `formerBranchTip` was already checked against the reflog, which outlives a rename.
  if (!localBranchName || formerBranchTip) {
    return
  }
  const currentBranch = await getGitCurrentBranchNameStrict((args) =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  )
  const owner = canonicalHostedReviewBranchIdentity(localBranchName)
  if (currentBranch && canonicalHostedReviewBranchIdentity(currentBranch) !== owner) {
    throw new Error(
      `fatal: '${remoteName}/${branchName}' belongs to '${owner}', but '${currentBranch}' is checked out.`
    )
  }
}
