import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readLiveRemoteDefaultBranch } from '../../../../shared/git/remotes/git-configured-branch-target'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { hasWorktreeBaseCommitRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { runRemoteTrackingBaseFetch } from '../../repositories/runtime-remote-tracking-base-fetch'

const REMOTE_TIMEOUT_MS = 30_000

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

/** Like taskFolderBaseCandidates, but a chosen remote comes first unless the name has its own. */
export async function chosenRemoteBaseCandidates(
  repoPath: string,
  ref: string | undefined,
  remote: string,
  options: LocalGitExecOptions
): Promise<string[]> {
  const candidates = taskFolderBaseCandidates(ref, remote)
  if (candidates.length < 2 || !ref?.includes('/')) {
    return candidates
  }
  return (await resolveRemoteTrackingBase(repoPath, candidates[0], options))
    ? candidates
    : candidates.toReversed()
}

/** The remote's default branch; Git before 2.48 records none for an added remote, so ask it. */
export async function chosenRemoteDefaultBase(
  repoPath: string,
  remote: string,
  options: LocalGitExecOptions
): Promise<string | null> {
  if (await hasWorktreeBaseCommitRef(repoPath, `refs/remotes/${remote}/HEAD`, options)) {
    return `${remote}/HEAD`
  }
  const branch = await readLiveRemoteDefaultBranch(
    (args) =>
      gitExecFileAsync(args, {
        cwd: repoPath,
        ...options,
        useConfiguredSshCommandForNetwork: true,
        timeout: REMOTE_TIMEOUT_MS
      }),
    remote
  )
  const base = branch && (await resolveRemoteTrackingBase(repoPath, `${remote}/${branch}`, options))
  if (!base) {
    return null
  }
  if (!(await hasWorktreeBaseCommitRef(repoPath, base.ref, options))) {
    try {
      await runRemoteTrackingBaseFetch(repoPath, base, options, REMOTE_TIMEOUT_MS)
    } catch {
      return null
    }
  }
  return base.base
}

export function unknownRemoteDefaultMessage(remote: string, memberDisplayName: string): string {
  return `Choose a base branch for "${memberDisplayName}". Could not read the default branch of remote "${remote}".`
}

/** The main repo's bases, read from its chosen remote like those of the other repos. */
export async function taskFolderAnchorBases(
  repoPath: string,
  anchor:
    | { memberId: string; displayName: string; defaultBaseBranch?: string; defaultRemote?: string }
    | undefined,
  request: { memberBaseBranches?: Record<string, string>; baseBranch?: string }
): Promise<{ anchorOverrideBase?: string; anchorDefaultBase?: string }> {
  if (!anchor) {
    return {}
  }
  const remote = optionalGitArg(anchor.defaultRemote)
  const override = optionalGitArg(request.memberBaseBranches?.[anchor.memberId])
  if (override) {
    return { anchorOverrideBase: await anchorBase(repoPath, override, remote) }
  }
  const name = optionalGitArg(anchor.defaultBaseBranch ?? (remote && 'HEAD'))
  // An explicit base wins over the project default, so don't ask the remote for one.
  if (!name || request.baseBranch) {
    return {}
  }
  if (remote && name === 'HEAD') {
    const base = await chosenRemoteDefaultBase(repoPath, remote, gitOptionsFor(repoPath))
    if (!base) {
      throw new Error(unknownRemoteDefaultMessage(remote, anchor.displayName))
    }
    return { anchorDefaultBase: base }
  }
  return { anchorDefaultBase: await anchorBase(repoPath, name, remote) }
}

async function anchorBase(
  repoPath: string,
  name: string,
  remote: string | undefined
): Promise<string> {
  if (!remote) {
    return name
  }
  const options = gitOptionsFor(repoPath)
  const candidates = await chosenRemoteBaseCandidates(repoPath, name, remote, options)
  // Creation fetches a missing remote branch itself; only an existing local one may take its place.
  if (name.includes('/')) {
    for (const candidate of candidates) {
      if (await hasWorktreeBaseCommitRef(repoPath, candidate, options)) {
        return candidate
      }
    }
  }
  return candidates[0]
}

function optionalGitArg(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && !trimmed.startsWith('-') && !trimmed.includes('\0') ? trimmed : undefined
}

function gitOptionsFor(repoPath: string): LocalGitExecOptions {
  const wslDistro = parseWslUncPath(repoPath)?.distro
  return wslDistro ? { wslDistro } : {}
}
