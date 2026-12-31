import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { readLiveRemoteDefaultBranch } from '#shared/git/remotes/git-configured-branch-target'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { isFullGitObjectId } from '../../../git/refs/resolution/commit-object-ref'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import {
  hasLocalWorktreeBaseRef,
  hasWorktreeBaseCommitRef
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { runRemoteTrackingBaseFetch } from '../../repositories/runtime-remote-tracking-base-fetch'

// One limit for the whole optional lookup, so an unresponsive remote cannot hold up a create.
const REMOTE_LOOKUP_LIMIT_MS = 10_000

/** The refs a member's base name can mean, in the order they are tried. */
export function taskFolderBaseCandidates(ref: string | undefined, remote: string): string[] {
  const trimmed = optionalGitArg(ref)
  if (!trimmed) {
    return []
  }
  if (trimmed.startsWith('refs/') || trimmed.startsWith(`${remote}/`)) {
    return [trimmed]
  }
  return trimmed.includes('/')
    ? [trimmed, `${remote}/${trimmed}`]
    : [`${remote}/${trimmed}`, trimmed]
}

/** The remote's default branch; Git before 2.48 records none for an added remote, so ask it. */
export async function chosenRemoteDefaultBase(
  repoPath: string,
  remote: string,
  options: LocalGitExecOptions
): Promise<string | null> {
  const recorded = await resolveRemoteTrackingBase(repoPath, `${remote}/HEAD`, options)
  // The setting is free text; never contact a URL or path that is not a configured remote.
  if (recorded?.remote !== remote) {
    return null
  }
  if (await hasWorktreeBaseCommitRef(repoPath, recorded.ref, options)) {
    return recorded.base
  }
  const signal = AbortSignal.timeout(REMOTE_LOOKUP_LIMIT_MS)
  const branch = await readLiveRemoteDefaultBranch(
    (args) =>
      gitExecFileAsync(args, {
        cwd: repoPath,
        ...options,
        useConfiguredSshCommandForNetwork: true,
        signal
      }),
    remote
  )
  return branch && usableRemoteBase(repoPath, remote, branch, options, signal)
}

/** A branch of a configured remote, or null when it can't be used. */
function usableRemoteBase(...args: Parameters<typeof fetchedRemoteBase>): Promise<string | null> {
  return fetchedRemoteBase(...args).catch(() => null)
}

/** Fetches the branch if this clone lacks it; null when the remote is not configured. */
async function fetchedRemoteBase(
  repoPath: string,
  remote: string,
  branch: string,
  options: LocalGitExecOptions,
  signal = AbortSignal.timeout(REMOTE_LOOKUP_LIMIT_MS)
): Promise<string | null> {
  const base = await resolveRemoteTrackingBase(repoPath, `${remote}/${branch}`, options)
  if (base?.remote !== remote) {
    return null
  }
  if (!(await hasWorktreeBaseCommitRef(repoPath, base.ref, options))) {
    await runRemoteTrackingBaseFetch(repoPath, base, { ...options, signal }, REMOTE_LOOKUP_LIMIT_MS)
  }
  return base.base
}

/** The main repo's bases, read from its chosen remote like those of the other repos. */
export async function taskFolderAnchorBases(
  repoPath: string,
  anchor: { memberId: string; defaultBaseBranch?: string; defaultRemote?: string } | undefined,
  request: { memberBaseBranches?: Record<string, string>; baseBranch?: string },
  gitOptions: LocalGitExecOptions
): Promise<{ anchorOverrideBase?: string; anchorDefaultBase?: string }> {
  if (!anchor) {
    return {}
  }
  const remote = optionalGitArg(anchor.defaultRemote)
  const override = optionalGitArg(request.memberBaseBranches?.[anchor.memberId])
  if (override) {
    return {
      anchorOverrideBase: await anchorBase(
        repoPath,
        override,
        remote,
        gitOptions,
        hasWorktreeBaseCommitRef
      )
    }
  }
  const name = optionalGitArg(anchor.defaultBaseBranch ?? (remote && 'HEAD'))
  // An explicit base wins over the project default, so don't ask the remote for one.
  if (!name || request.baseBranch) {
    return {}
  }
  // Creation ignores a tag as a saved base, so a tag must not hide the remote's branch here.
  return {
    anchorDefaultBase: await anchorBase(repoPath, name, remote, gitOptions, hasLocalWorktreeBaseRef)
  }
}

async function anchorBase(
  repoPath: string,
  name: string,
  remote: string | undefined,
  options: LocalGitExecOptions,
  existsLocally: typeof hasWorktreeBaseCommitRef
): Promise<string> {
  if (!remote) {
    return name
  }
  const [first, onChosenRemote] = taskFolderBaseCandidates(name, remote)
  if (first === `${remote}/HEAD`) {
    return (await chosenRemoteDefaultBase(repoPath, remote, options)) ?? first
  }
  if (first !== name) {
    if (isFullGitObjectId(name)) {
      return name
    }
    if (await hasWorktreeBaseCommitRef(repoPath, first, options)) {
      return first
    }
    try {
      return (await fetchedRemoteBase(repoPath, remote, name, options)) ?? first
    } catch (error) {
      // Unless the remote lacks it, a local branch of this name must not silently stand in for it.
      return isMissingRemoteRefGitError(error) ? name : first
    }
  }
  if (
    !onChosenRemote ||
    (await resolveRemoteTrackingBase(repoPath, name, options)) ||
    (await existsLocally(repoPath, name, options))
  ) {
    return first
  }
  return (await usableRemoteBase(repoPath, remote, name, options)) ?? name
}

function optionalGitArg(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && !trimmed.startsWith('-') && !trimmed.includes('\0') ? trimmed : undefined
}
