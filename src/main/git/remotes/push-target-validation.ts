import type { GitPushTarget } from '../../../shared/worktree/types'
import { assertValidGitPushTarget } from '../../../shared/git/remotes/git-push-target-validation'
import { isLocalFilesystemRemote } from '../../../shared/git/remotes/git-remote-identity'
import {
  effectiveGitHubRemoteHost,
  type GitHubRemoteIdentity,
  parseGitHubRemoteIdentity,
  rawSshTransportHost,
  userlessScpHost
} from '../../github/repositories/github-remote-identity-parsing'
import {
  resolveSshConfigHostname,
  type SshConfigResolutionContext
} from '../../github/repositories/github-ssh-host-alias-resolution'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import type { GitExecOptions as GitCommandExecOptions } from '../command-runner/git-exec-options'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'

type GitExecOptions = Pick<GitCommandExecOptions, 'wslDistro' | 'admissionTier'>

export async function validateGitPushTarget(
  repoPath: string,
  target: unknown,
  options: GitExecOptions = {}
): Promise<GitPushTarget> {
  assertValidGitPushTarget(target)
  await gitExecFileAsync(['check-ref-format', '--branch', target.branchName], {
    cwd: repoPath,
    ...options
  })
  return target
}

async function matchesForkPushUrl(
  url: string,
  fork: GitHubRemoteIdentity,
  context: SshConfigResolutionContext
): Promise<boolean> {
  const transportUrl = userlessScpHost(url) && !isLocalFilesystemRemote(url) ? `git@${url}` : url
  const actual = parseGitHubRemoteIdentity(transportUrl)
  if (
    !actual ||
    actual.owner.toLowerCase() !== fork.owner.toLowerCase() ||
    actual.repo.toLowerCase() !== fork.repo.toLowerCase()
  ) {
    return false
  }
  // Only the push transport reads SSH config. The PR's host is the expected destination.
  const host = rawSshTransportHost(transportUrl)
  const hostname = host ? (await resolveSshConfigHostname(host, context)).hostname : null
  return effectiveGitHubRemoteHost(actual.host, hostname) === fork.host
}

export async function validateGitPushUrls(
  repoPath: string,
  { remoteName, remoteUrl }: GitPushTarget,
  options: GitRuntimeOptions
): Promise<void> {
  if (!remoteUrl) {
    return
  }
  const { stdout } = await gitExecFileAsync(
    ['remote', 'get-url', '--push', '--all', '--', remoteName],
    gitOptionsForWorktree(repoPath, options)
  )
  const fork = parseGitHubRemoteIdentity(remoteUrl)
  const context = { repoPath, wslDistro: options.wslDistro }
  for (const url of stdout.replace(/\r?\n$/, '').split(/\r?\n/)) {
    if (!fork || !(await matchesForkPushUrl(url, fork, context))) {
      throw new Error('Push URL does not match the PR fork.')
    }
  }
}
