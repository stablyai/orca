import {
  type BranchSwitchTarget,
  type BranchSwitchCreation,
  isBranchNameValid
} from '#shared/git/branch-switch-target'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { branchBlockedReason } from '../../refs/resolution/branch-namespace-conflict'
import { HostCopyError, type HostCopyErrorData } from '#shared/host-copy/host-copy-error'

export class BranchSwitchCollisionError extends HostCopyError {
  declare readonly data: HostCopyErrorData & { existingBranch: string }

  constructor(readonly branch: string) {
    super('branchAlreadyExists', { branch })
    this.data = { ...this.data, existingBranch: branch }
  }
}

export async function readCurrentBranch(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  return getGitCurrentBranchName((args) =>
    gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  )
}

export async function readBranchSwitchHead(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string | undefined> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', 'HEAD'],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() || undefined
  } catch {
    return undefined
  }
}

export async function validateNewBranchName(
  path: string,
  name: string,
  options: GitRuntimeOptions
): Promise<void> {
  if (!isBranchNameValid(name)) {
    throw new HostCopyError('branchNameInvalid')
  }
  await gitExecFileAsync(
    ['check-ref-format', '--branch', name],
    gitOptionsForWorktree(path, options)
  ).catch(() => {
    throw new HostCopyError('branchNameInvalid')
  })
}

export async function resolveBranchSwitchTarget(
  path: string,
  target: BranchSwitchTarget,
  options: GitRuntimeOptions
): Promise<{ branch: string; creation?: BranchSwitchCreation }> {
  const execution = gitOptionsForWorktree(path, { ...options, admissionTier: 'interactive' })
  const run = (args: string[]) => gitExecFileAsync(args, execution)
  if (target.kind === 'new') {
    await validateNewBranchName(path, target.name, { ...options, admissionTier: 'interactive' })
    return { branch: target.name, creation: { kind: 'new' } }
  }
  if (!isBranchNameValid(target.name)) {
    throw new HostCopyError('branchNameInvalid')
  }
  const full =
    target.kind === 'local'
      ? `refs/heads/${target.name}`
      : `refs/remotes/${target.name.replace(/^refs\/remotes\//, '')}`
  const { stdout } = await run([
    'for-each-ref',
    '--format=%(refname)%09%(upstream)%09%(symref)%09%(upstream:remoteref)',
    target.kind === 'remote' ? 'refs/heads/' : full,
    ...(target.kind === 'remote' ? [full] : [])
  ])
  const rows = stdout
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
  const selected = rows.find((row) => row[0] === full)
  if (!selected || selected[2]) {
    throw new HostCopyError('branchNoLongerAvailable')
  }
  if (target.kind === 'local') {
    return { branch: target.name }
  }
  const trackers = rows.filter((row) => row[0]?.startsWith('refs/heads/') && row[1] === full)
  const tracker = trackers.find((row) => row[0] === row[3]) ?? trackers[0]
  if (tracker?.[0]) {
    return { branch: tracker[0].slice('refs/heads/'.length) }
  }
  const remotes = (
    await run(['remote']).catch((error) => {
      if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error
      }
      throw new HostCopyError('branchRemotesUnreadable')
    })
  ).stdout
    .trim()
    .split('\n')
    .sort((a, b) => b.length - a.length)
  const remotePath = full.slice('refs/remotes/'.length)
  const remote = remotes.find((name) => name && remotePath.startsWith(`${name}/`))
  if (!remote) {
    throw new HostCopyError('branchRemoteNotConfigured')
  }
  const branch = remotePath.slice(remote.length + 1)
  // Checking out `@` by name would stay on HEAD and still succeed.
  if (!isBranchNameValid(branch)) {
    throw new HostCopyError('branchNameInvalid')
  }
  if (rows.some((row) => row[0] === `refs/heads/${branch}`)) {
    throw new BranchSwitchCollisionError(branch)
  }
  return { branch, creation: { kind: 'remote', startPoint: full } }
}

export function branchSwitchFailure(
  error: unknown,
  branch: string,
  creationKind?: BranchSwitchCreation['kind']
): Error {
  if (error instanceof BranchSwitchCollisionError) {
    return error
  }
  const text = readGitCommandFailureStderr(error) ?? (error instanceof Error ? error.message : '')
  if (/already exists/.test(text)) {
    return new BranchSwitchCollisionError(branch)
  }
  // Why: git quotes the path raw, so an apostrophe inside it must not end the match.
  const occupied = /(?:already checked out at|already used by worktree at) (['"])(.+)\1\s*$/m.exec(
    text
  )
  if (occupied) {
    return new HostCopyError('branchCheckedOutElsewhere', { path: occupied[2] })
  }
  const blocker = blockingBranchOf(text)
  if (blocker) {
    const reason = branchBlockedReason(branch, blocker)
    return new Error(creationKind === 'remote' ? reason : `${reason} Pick a different branch name.`)
  }
  return trackingFailure(text, branch) ?? new HostCopyError('branchSwitchFailed')
}

/** Git cannot hold both `feature` and `feature/login`; it names the branch in the way. */
export function blockingBranchOf(text: string): string | undefined {
  return / 'refs\/heads\/(\S+)' exists; cannot create 'refs\/heads\//.exec(text)?.[1]
}

export function branchSwitchTrackingFailure(text: string, branch: string): string | null {
  return trackingFailure(text, branch)?.message ?? null
}

function trackingFailure(text: string, branch: string): HostCopyError | null {
  if (/cannot set up tracking information/.test(text)) {
    return new HostCopyError('branchTrackingNotFetched', { branch })
  }
  if (/could not lock config|config.*lock|config.lock/.test(text)) {
    return new HostCopyError('branchTrackingBusy')
  }
  return null
}
