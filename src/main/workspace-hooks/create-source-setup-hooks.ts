import type { Repo } from '#shared/repository/repo-types'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { parseOrcaYamlFile } from '#shared/workspace-setup/orca-yaml'
import { scopeHooksToRepoKind } from '#shared/folder-workspaces/folder-workspace-hooks'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { resolveWorktreeAddBaseRef } from '#shared/worktree/base-refs/base-ref'
import type { SetupHooksCreateSource } from '#shared/worktree/setup-hooks-create-source'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  getDefaultBaseRefAsync,
  type LocalGitExecOptions
} from '../git/refs/resolution/repo-default-base-ref'
import {
  hasLocalWorktreeBaseRef,
  hasWorktreeBaseCommitRef
} from '../git/worktrees/creation/worktree-base-ref-probe'
import {
  resolveLocalWorktreeCreateBase,
  type RemoteTrackingBaseProbes
} from '../workspaces/creation/local-worktree-create-base'

// Leaves the 15 s hooks-check RPC room to fall back to the checkout read.
const CREATE_SOURCE_READ_DEADLINE_MS = 8_000

/** `unreadable`: the file is there but can't be parsed, which null hooks alone don't tell. */
export type CreateSourceHooks = { hooks: OrcaHooks | null; unreadable?: true }

class DeadlinePassed extends Error {}

/**
 * The orca.yaml hooks at the ref a create will check out. Undefined when that ref can't be read in
 * time; callers then read the project checkout, as before, and the host's created-worktree check stays the backstop.
 */
export async function readCreateSourceSetupHooks(args: {
  repo: Repo
  source: SetupHooksCreateSource
  runtime: RemoteTrackingBaseProbes
  gitOptions: LocalGitExecOptions
}): Promise<CreateSourceHooks | undefined> {
  if (isFolderRepo(args.repo)) {
    return undefined
  }
  const deadline = Date.now() + CREATE_SOURCE_READ_DEADLINE_MS
  // Git admission refuses past the deadline, even for a step the race already abandoned.
  const gated = { ...args.gitOptions, canStart: () => Date.now() < deadline }
  const step = async <T>(work: () => Promise<T>): Promise<T> => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new DeadlinePassed()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new DeadlinePassed()), remaining)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    const ref = await step(() => resolveCreateSourceRef(args, gated, step))
    return ref ? await step(() => readOrcaYamlAtRef(args.repo, ref, gated)) : undefined
  } catch {
    return undefined
  }
}

async function resolveCreateSourceRef(
  args: Parameters<typeof readCreateSourceSetupHooks>[0],
  gitOptions: LocalGitExecOptions,
  step: <T>(work: () => Promise<T>) => Promise<T>
): Promise<string | null> {
  const { repo, source, runtime } = args
  // Explicit reuse checks out exactly the local branch when it exists, otherwise creates it from the base.
  if (source.kind === 'branch') {
    const localRef = `refs/heads/${source.ref}`
    if (await step(() => hasWorktreeBaseCommitRef(repo.path, localRef, gitOptions))) {
      return localRef
    }
  }
  // Ungated and never aborted: past the deadline create joins this same fetch.
  const refreshBase: RemoteTrackingBaseProbes['getOrStartRemoteTrackingBaseRefresh'] = (
    repoPath,
    base
  ) => runtime.getOrStartRemoteTrackingBaseRefresh(repoPath, base, args.gitOptions)
  const chosenBase = await step(() =>
    resolveLocalWorktreeCreateBase({
      repoPath: repo.path,
      requestedBaseBranch: source.baseBranch,
      repoWorktreeBaseRef: repo.worktreeBaseRef,
      resolveDefaultBaseRef: () => getDefaultBaseRefAsync(repo.path, gitOptions),
      gitOptions,
      probes: {
        resolveRemoteTrackingBase: runtime.resolveRemoteTrackingBase.bind(runtime),
        hasRemoteTrackingRef: runtime.hasRemoteTrackingRef.bind(runtime),
        getOrStartRemoteTrackingBaseRefresh: refreshBase
      }
    })
  )
  if (!chosenBase) {
    return null
  }
  const { baseBranch, refreshResult } = chosenBase
  // Refresh exactly when create would, sharing its in-flight fetch and freshness.
  const remoteBase = await step(() =>
    runtime.resolveRemoteTrackingBase(repo.path, baseBranch, gitOptions)
  )
  if (remoteBase && !refreshResult) {
    const [hasRemoteRef, hasLocalRef] = await step(() =>
      Promise.all([
        runtime.hasRemoteTrackingRef(repo.path, remoteBase, gitOptions),
        hasLocalWorktreeBaseRef(repo.path, baseBranch, gitOptions)
      ])
    )
    if (hasRemoteRef || !hasLocalRef) {
      await step(() => refreshBase(repo.path, remoteBase))
    }
  }
  const qualified = await step(() =>
    resolveWorktreeAddBaseRef(baseBranch, (candidate) =>
      hasWorktreeBaseCommitRef(repo.path, candidate, gitOptions)
    )
  )
  return (await step(() => hasWorktreeBaseCommitRef(repo.path, qualified, gitOptions)))
    ? qualified
    : null
}

async function readOrcaYamlAtRef(
  repo: Repo,
  ref: string,
  gitOptions: LocalGitExecOptions
): Promise<CreateSourceHooks | undefined> {
  const { stdout: entry } = await gitExecFileAsync(
    ['ls-tree', '--end-of-options', ref, '--', 'orca.yaml'],
    {
      cwd: repo.path,
      ...gitOptions
    }
  )
  const trimmed = entry.trim()
  if (!trimmed) {
    return { hooks: null }
  }
  // A symlink's blob is its target path; the checkout follows it, so read the checkout instead.
  if (!trimmed.startsWith('100')) {
    return undefined
  }
  const match = /^100\d{3}\s+blob\s+([0-9a-f]{40,64})\t/.exec(trimmed)
  if (!match) {
    return undefined
  }
  const { stdout } = await gitExecFileAsync(['cat-file', 'blob', '--', match[1]], {
    cwd: repo.path,
    ...gitOptions
  })
  const hooks = parseOrcaYamlFile(stdout)
  return hooks === undefined
    ? { hooks: null, unreadable: true }
    : { hooks: scopeHooksToRepoKind(repo, hooks) }
}
