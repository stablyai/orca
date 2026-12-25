import type { Store } from '../persistence/loading-store/store'
import type { Repo } from '../../shared/repository/repo-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { resolveDefaultBaseRefWithLocalGit } from '../git/refs/resolution/repo-default-base-ref'
import { getLocalProjectGitExecOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { resolveWorktreeCreateBase } from '../workspaces/creation/worktree-create-base'
import { resolveWorktreeAddBaseRef } from '../../shared/worktree/base-refs/base-ref'
import { splitRemoteBranchNameByKnownRemote } from '../../shared/git/remotes/git-effective-upstream'
import { isSafeGitRefName } from '../../shared/git/status/git-status-upstream-ref'

const PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS = 15_000
const TRACKING_REF_PREFIX = 'refs/remotes/'

export async function resolveProvisionedRootRemoteDefault(
  store: Store,
  repo: Repo,
  signal?: AbortSignal
): Promise<{ ref: string; head: string; remoteUrl: string } | null> {
  const options = {
    ...getLocalProjectGitExecOptions(store, repo),
    signal,
    timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS
  }
  const runGit = (args: string[]) => gitExecFileAsync(args, options)
  try {
    const base = repo.worktreeBaseRef?.trim()
    const tracking =
      base && (!base.startsWith('refs/') || base.startsWith(TRACKING_REF_PREFIX))
        ? await splitRemoteBranchNameByKnownRemote(runGit, base.replace(/^refs\/remotes\//, ''))
        : null
    if (base?.startsWith('refs/') && !base.startsWith('refs/heads/') && !tracking) {
      return null
    }
    const remote = tracking?.remoteName ?? repo.gitRemoteIdentity?.remoteName ?? 'origin'
    const branch = tracking?.branchName ?? base?.replace(/^refs\/heads\//, '')
    const target = !branch || branch === 'HEAD' ? 'HEAD' : `refs/heads/${branch}`
    if (target !== 'HEAD' && !isSafeGitRefName(target)) {
      return null
    }
    const [{ stdout: refs }, { stdout: url }] = await Promise.all([
      runGit(['ls-remote', '--symref', '--', remote, target]),
      runGit(['remote', 'get-url', '--', remote])
    ])
    const ref = target === 'HEAD' ? /^ref: (refs\/heads\/\S+)\tHEAD\r?$/m.exec(refs)?.[1] : target
    const head = refs
      .split(/\r?\n/)
      .map((line) => line.split('\t'))
      .find(([oid, name]) => name === target && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid))?.[0]
    const remoteUrl = url.trim()
    return ref && head && remoteUrl ? { ref, head, remoteUrl } : null
  } catch {
    return null
  }
}

export async function resolveProvisionedRootSource(
  store: Store,
  repo: Repo,
  requestedRef?: string,
  signal?: AbortSignal
): Promise<{ ref: string; head: string; remoteUrl?: string } | null> {
  const gitOptions = {
    ...getLocalProjectGitExecOptions(store, repo),
    ...(signal ? { signal } : {})
  }
  const resolveHead = async (ref: string): Promise<string | null> => {
    if (!ref || ref.startsWith('-')) {
      return null
    }
    try {
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
        { ...gitOptions, timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS }
      )
      return stdout.trim() || null
    } catch {
      return null
    }
  }
  const ref = await resolveWorktreeCreateBase({
    requestedBaseBranch: requestedRef?.trim() || undefined,
    repoWorktreeBaseRef: repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => resolveDefaultBaseRefWithLocalGit(gitOptions),
    isBaseUsable: async (candidate) => Boolean(await resolveHead(candidate))
  })
  if (!ref) {
    return null
  }
  const head = await resolveHead(ref)
  if (!head) {
    return null
  }
  const remoteSource = await resolveRemoteSource(ref, resolveHead, gitOptions)
  return remoteSource ? { ...remoteSource, head } : { ref, head }
}

async function resolveRemoteSource(
  ref: string,
  resolveHead: (ref: string) => Promise<string | null>,
  gitOptions: { cwd: string; wslDistro?: string; signal?: AbortSignal }
): Promise<{ ref: string; remoteUrl: string } | null> {
  const qualified = await resolveWorktreeAddBaseRef(ref, async (candidate) =>
    Boolean(await resolveHead(candidate))
  )
  if (!qualified.startsWith(TRACKING_REF_PREFIX)) {
    return null
  }
  try {
    const runGit = (args: string[]) =>
      gitExecFileAsync(args, {
        ...gitOptions,
        timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS
      })
    const tracking = await splitRemoteBranchNameByKnownRemote(
      runGit,
      qualified.slice(TRACKING_REF_PREFIX.length)
    )
    if (!tracking) {
      return null
    }
    const { stdout: remoteUrl } = await runGit(['remote', 'get-url', '--', tracking.remoteName])
    return remoteUrl.trim()
      ? { ref: `refs/heads/${tracking.branchName}`, remoteUrl: remoteUrl.trim() }
      : null
  } catch {
    return null
  }
}
