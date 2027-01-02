import { fetchDespiteSubmoduleFailure } from '#shared/git/fetch/git-fetch-submodule-failure'
import type { GitPushTarget } from '#shared/worktree/types'
import {
  findGitRemoteNameByFetchUrl,
  parseGitRemoteFetchUrls
} from '#shared/git/remotes/git-remote-url-index'
import { resolveConfiguredRemoteBranchName } from '../refs/snapshot/branch-ref-snapshot-data'
import { getGitConfigValue } from '#shared/git/remotes/git-configured-branch-target'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { canonicalHostedReviewBranchIdentity } from '#shared/worktree/hosted-review/hosted-review-links'
import { probeExactRefs, probeExactRefsViaForEachRef } from '../refs/resolution/exact-ref-probe'
import {
  remoteHasOrcaProvenance,
  sameGitHubRemoteUrl,
  type GitRemoteExec
} from './worktree-push-target-cleanup'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { parseGitLabProjectRefCandidate } from '../../gitlab/projects/project-ref-parser'
import {
  buildNarrowForkFetchRefspec,
  ensureRemoteAlsoTracksBranch,
  ensureRemoteTracksBranchNarrowly,
  forkFetchExcludesBranch,
  getRemoteFetchRefspecs
} from '../refs/fork-remotes/fork-remote-refspec'

/** Runs one read-and-write of a repository's Git config at a time. */
export type ForkRemoteConfigQueue = <T>(write: () => Promise<T>) => Promise<T>

// One remote -v avoids a subprocess per configured remote (#17914).
async function readRemotesVerbose(execGit: GitRemoteExec, repoPath: string): Promise<string> {
  try {
    return (await execGit(['remote', '-v'], repoPath)).stdout
  } catch {
    return ''
  }
}

// Persisted push targets cross IPC; only github.com, a host this repo already uses, or a gh-authenticated host may gain a new remote.
async function isKnownPushTargetHost(
  remotesVerbose: string,
  remoteUrl: string,
  isAuthenticatedGitHubHost: (host: string) => Promise<boolean>
): Promise<boolean> {
  const host = parseGitHubRemoteIdentity(remoteUrl)?.host
  if (!host) {
    return false
  }
  if (host === 'github.com') {
    return true
  }
  for (const url of parseGitRemoteFetchUrls(remotesVerbose).values()) {
    // A GitLab project can be in a subgroup.
    const knownHost = (parseGitHubRemoteIdentity(url) ?? parseGitLabProjectRefCandidate(url))?.host
    // Enterprise SSH-over-443 remotes use ssh.<host> while the API reports <host>.
    if (knownHost === host || knownHost === `ssh.${host}`) {
      return true
    }
  }
  // SSH Host aliases hide the API host from remote URLs; the PR lookup already required gh auth for it.
  return isAuthenticatedGitHubHost(host)
}

// Named-remote probes keep repeated materialization independent of remote-table size.
export async function remoteAlreadyMatchesUrl(
  execGit: GitRemoteExec,
  repoPath: string,
  remoteName: string,
  remoteUrl: string
): Promise<boolean> {
  try {
    const { stdout } = await execGit(['remote', 'get-url', '--', remoteName], repoPath)
    return sameGitHubRemoteUrl(stdout.trim(), remoteUrl)
  } catch {
    return false
  }
}

// Deferred materialization still needs upstream; resolve local HEAD because collision-renamed branches differ from the PR head.
async function resolveCheckedOutBranchName(
  execGit: GitRemoteExec,
  repoPath: string
): Promise<string | null> {
  return getGitCurrentBranchName((args) => execGit(args, repoPath))
}

function parseRemoteNamesFromVerbose(remotesVerbose: string): Set<string> | undefined {
  const names = new Set<string>()
  for (const line of remotesVerbose.split(/\r?\n/)) {
    if (!line) {
      continue
    }
    const tabIndex = line.indexOf('\t')
    if (tabIndex <= 0) {
      return undefined
    }
    names.add(line.slice(0, tabIndex).trim())
  }
  return names.size ? names : undefined
}

async function ensureUniqueRemoteName(
  execGit: GitRemoteExec,
  repoPath: string,
  preferred: string,
  knownRemotes?: ReadonlySet<string>
): Promise<string> {
  const existing =
    knownRemotes ??
    new Set(
      (await execGit(['remote'], repoPath)).stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    )
  if (!existing.has(preferred)) {
    return preferred
  }
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${preferred}-${suffix}`
    if (!existing.has(candidate)) {
      return candidate
    }
  }
  throw new Error(`Could not find an available remote name for ${preferred}.`)
}

/** A conflict can also come from a different remote, a child ref, or a longer remote name. */
export async function findTrackedPushTargetRemoteUrl(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget
): Promise<string | null> {
  const fetchUrls = parseGitRemoteFetchUrls(await readRemotesVerbose(execGit, repoPath))
  const targetUrl = target.remoteUrl ?? fetchUrls.get(target.remoteName)
  if (!targetUrl) {
    return null
  }
  const remotes = new Set(fetchUrls.keys())
  const refs: string[] = []
  for (const [name, url] of fetchUrls) {
    if (!sameGitHubRemoteUrl(url, targetUrl)) {
      continue
    }
    const ref = `refs/remotes/${name}/${target.branchName}`
    if (resolveConfiguredRemoteBranchName(ref, remotes) === target.branchName) {
      refs.push(ref)
    }
  }
  const { presentRefs } = await probeExactRefsViaForEachRef((args) => execGit(args, repoPath), refs)
  return presentRefs.length ? targetUrl : null
}

// Only Orca-owned remotes may drop existing fetch rules or change tag handling.
export async function trackReusedForkBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  remoteName: string,
  branchName: string,
  createdByKnownWorktree = false
): Promise<void> {
  const track =
    createdByKnownWorktree || (await remoteHasOrcaProvenance(execGit, repoPath, remoteName))
      ? ensureRemoteTracksBranchNarrowly
      : ensureRemoteAlsoTracksBranch
  await track(execGit, repoPath, remoteName, branchName)
}

async function configureForkRemote(
  execGit: GitRemoteExec,
  repoPath: string,
  { remoteName: preferredName, branchName }: GitPushTarget,
  remoteUrl: string,
  isRemoteCreatedByKnownWorktree: (existingRemote: string) => boolean
): Promise<{ remoteName: string; remoteCreated: boolean; remoteAddedHere: boolean }> {
  const remotesVerbose = await readRemotesVerbose(execGit, repoPath)
  const existingRemote = findGitRemoteNameByFetchUrl(remotesVerbose, (candidateUrl) =>
    sameGitHubRemoteUrl(candidateUrl, remoteUrl)
  )
  if (existingRemote) {
    // Reused Orca remotes retain ownership so removing the final worktree can reclaim them.
    const remoteCreated = isRemoteCreatedByKnownWorktree(existingRemote)
    // The migration sweep may drop a wide rule before this branch is stored, so narrow owned remotes now.
    await trackReusedForkBranch(execGit, repoPath, existingRemote, branchName, remoteCreated)
    return { remoteName: existingRemote, remoteCreated, remoteAddedHere: false }
  }
  const remoteName = await ensureUniqueRemoteName(
    execGit,
    repoPath,
    preferredName,
    parseRemoteNamesFromVerbose(remotesVerbose)
  )
  // Restrict branches and tags at creation so even transient config cannot import the whole fork.
  await execGit(
    ['remote', 'add', '-t', branchName, '--no-tags', '--', remoteName, remoteUrl],
    repoPath
  )
  try {
    // Rewrite -t's literal refspec to the trailing-* form that tolerates deleted branches.
    await ensureRemoteTracksBranchNarrowly(execGit, repoPath, remoteName, branchName)
    // Git config provenance survives store purge and is removed with the remote.
    await execGit(['config', `remote.${remoteName}.orca-created`, 'true'], repoPath)
  } catch (error) {
    // Failed provenance setup must roll back or cleanup cannot reclaim the half-configured remote.
    await execGit(['remote', 'remove', '--', remoteName], repoPath).catch(() => {})
    throw error
  }
  return { remoteName, remoteCreated: true, remoteAddedHere: true }
}

export async function prepareWorktreePushTargetWithExec(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  isRemoteCreatedByKnownWorktree: (existingRemote: string) => boolean,
  isAuthenticatedGitHubHost: (host: string) => Promise<boolean>,
  queueConfig: ForkRemoteConfigQueue = (write) => write()
): Promise<GitPushTarget> {
  const { remoteCreated: _ignoredRemoteCreated, ...sanitizedTarget } = target
  let remoteName = target.remoteName
  let remoteCreated = false
  // Inherited ownership is not proof this call created the remote; only new additions may roll back.
  let remoteAddedHere = false
  if (target.remoteUrl) {
    const { remoteUrl } = target
    const remotesVerbose = await readRemotesVerbose(execGit, repoPath)
    const isConfigured = findGitRemoteNameByFetchUrl(remotesVerbose, (candidateUrl) =>
      sameGitHubRemoteUrl(candidateUrl, remoteUrl)
    )
    // The auth check can use the network, so it stays out of the queue.
    if (
      !isConfigured &&
      !(await isKnownPushTargetHost(remotesVerbose, remoteUrl, isAuthenticatedGitHubHost))
    ) {
      throw new Error('Invalid PR push target remote URL.')
    }
    ;({ remoteName, remoteCreated, remoteAddedHere } = await queueConfig(() =>
      configureForkRemote(execGit, repoPath, target, remoteUrl, isRemoteCreatedByKnownWorktree)
    ))
  }

  try {
    await fetchDespiteSubmoduleFailure(
      [
        'fetch',
        '--no-tags',
        '--end-of-options',
        remoteName,
        buildNarrowForkFetchRefspec(remoteName, target.branchName)
      ],
      (args) => execGit(args, repoPath)
    )
  } catch (error) {
    // Failed creation has no future removal event; roll back only this call's remote, unless a sibling added its branch.
    if (remoteAddedHere) {
      await queueConfig(async () => {
        if ((await getRemoteFetchRefspecs(execGit, repoPath, remoteName)).length === 1) {
          await execGit(['remote', 'remove', '--', remoteName], repoPath).catch(() => {})
        }
      })
    }
    throw error
  }
  return {
    ...sanitizedTarget,
    remoteName,
    ...(remoteCreated ? { remoteCreated: true } : {})
  }
}

// Every materialization path, including reuse, needs this local branch's upstream; PR head and local HEAD can differ.
export async function restoreUpstreamAfterMaterialize(
  execGit: GitRemoteExec,
  worktreePath: string,
  target: GitPushTarget
): Promise<GitPushTarget> {
  if (!target.remoteUrl) {
    return target
  }
  const checkedOutBranch = await resolveCheckedOutBranchName(execGit, worktreePath)
  if (
    !checkedOutBranch ||
    (target.localBranchName &&
      canonicalHostedReviewBranchIdentity(checkedOutBranch) !==
        canonicalHostedReviewBranchIdentity(target.localBranchName))
  ) {
    return target
  }
  return configureCreatedWorktreePushTargetWithExec(execGit, worktreePath, checkedOutBranch, target)
}

export async function configureCreatedWorktreePushTargetWithExec(
  execGit: GitRemoteExec,
  worktreePath: string,
  branchName: string,
  target: GitPushTarget
): Promise<GitPushTarget> {
  const ref = `refs/remotes/${target.remoteName}/${target.branchName}`
  try {
    await execGit(['branch', `--set-upstream-to=${ref}`, '--', branchName], worktreePath)
  } catch (error) {
    if (target.remoteUrl) {
      // Git refuses an upstream the user's own '^' refspec excludes; fetch and push already name the branch.
      if (
        await forkFetchExcludesBranch(execGit, worktreePath, target.remoteName, target.branchName)
      ) {
        return target
      }
      throw error
    }
    // A pull head can exist without a local tracking ref. Push and pull already use the explicit
    // target, and the first push sets the upstream with --set-upstream.
    const { absentRefs } = await probeExactRefs((args) => execGit(args, worktreePath), [ref])
    if (absentRefs.length === 0) {
      throw error
    }
  }
  if (target.remoteUrl) {
    await dropForkUrlPushRemote(execGit, worktreePath, branchName, target.remoteUrl)
  }
  return target
}

/** Creation named the fork by URL until its remote existed; a push remote of the user's own stays. */
async function dropForkUrlPushRemote(
  execGit: GitRemoteExec,
  worktreePath: string,
  branchName: string,
  remoteUrl: string
): Promise<void> {
  const key = `branch.${branchName}.pushRemote`
  if ((await getGitConfigValue((args) => execGit(args, worktreePath), key)) === remoteUrl) {
    await execGit(['config', '--local', '--unset', key], worktreePath)
  }
}
