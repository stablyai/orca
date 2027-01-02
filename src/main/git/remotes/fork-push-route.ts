import { retryOnGitLockContention } from '#shared/git/commands/git-lock-contention'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { escapeRegex } from '#shared/text/regex-escaping'
import type { GitPushTarget } from '#shared/worktree/types'
import { isQuietGitControlFlowExit } from '../command-runner/host-routing/git-command-resolution'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { parseRemoteProjectRefCandidate } from '../../gitlab/projects/project-ref-parser'
import { sameGitHubRemoteUrl, type GitRemoteExec } from './worktree-push-target-cleanup'
import { doesBranchOwnPushTargetSync } from './worktree-push-target-ownership'
import type { ForkRemoteConfigQueue } from './worktree-push-target-setup'

/** Names no remote, so Git refuses the push and its error says why. */
const FORK_UNAVAILABLE = 'fork-not-available-yet'

type PushRoute = {
  branch: string
  remote?: string
  merge?: string
  pushRemote?: string
  pushDefault?: string
  urls: Map<string, string>
  pushUrls: Map<string, string>
}

type ForkBranch = { branchName: string; remoteUrl: string }

type PushRouteWrites = Partial<Record<'remote' | 'merge' | 'pushRemote', string | null>>

/** Also reads the host of a GitLab project in a subgroup. */
export function pushTargetHost(remoteUrl: string): string | undefined {
  return (parseGitHubRemoteIdentity(remoteUrl) ?? parseRemoteProjectRefCandidate(remoteUrl))?.host
}

/** The part of the host check that never needs the network. */
export function isPushTargetHostInUse(remoteUrls: Iterable<string>, remoteUrl: string): boolean {
  const host = pushTargetHost(remoteUrl)
  if (!host || host === 'github.com') {
    return Boolean(host)
  }
  for (const url of remoteUrls) {
    const knownHost = pushTargetHost(url)
    // Enterprise SSH-over-443 remotes use ssh.<host> while the API reports <host>.
    if (knownHost === host || knownHost === `ssh.${host}`) {
      return true
    }
  }
  return false
}

async function readPushRoute(
  execGit: GitRemoteExec,
  worktreePath: string,
  namedBranch?: string
): Promise<PushRoute | null> {
  const branch =
    namedBranch ?? (await getGitCurrentBranchName((args) => execGit(args, worktreePath)))
  if (!branch) {
    return null
  }
  const branchKeys = `branch\\.${escapeRegex(branch)}\\.(remote|merge|pushremote)`
  const pattern = `^(${branchKeys}|remote\\.(pushdefault|.*\\.(url|pushurl)))$`
  const { stdout } = await execGit(
    ['config', '--null', '--get-regexp', pattern],
    worktreePath
  ).catch((error: unknown) => {
    if (isQuietGitControlFlowExit(error)) {
      return { stdout: '' }
    }
    throw error
  })
  const route: PushRoute = { branch, urls: new Map(), pushUrls: new Map() }
  for (const record of stdout.split('\0')) {
    const [, key = '', value = ''] = /^([^\n]*)\n([^]*)$/.exec(record) ?? []
    if (key === 'remote.pushdefault') {
      route.pushDefault = value
    } else if (key.startsWith('remote.')) {
      const [, name = '', kind] = /^remote\.([^]*)\.(url|pushurl)$/.exec(key) ?? []
      const urls = kind === 'pushurl' ? route.pushUrls : route.urls
      urls.set(name, urls.get(name) ?? value)
    } else if (key.endsWith('.remote')) {
      route.remote = value
    } else if (key.endsWith('.merge')) {
      route.merge = value
    } else if (key.endsWith('.pushremote')) {
      route.pushRemote = value
    }
  }
  return route
}

function unavailableForkName({ urls }: PushRoute): string {
  return urls.has(FORK_UNAVAILABLE) ? `${FORK_UNAVAILABLE}-2` : FORK_UNAVAILABLE
}

function reachesRepository({ urls }: PushRoute, remote: string, repositoryUrl: string): boolean {
  return sameGitHubRemoteUrl(urls.get(remote) ?? remote, repositoryUrl)
}

/** Neither a configured remote, a URL nor this repository: a stand-in, or a remote since removed. */
function leadsNowhere({ urls }: PushRoute, remote: string): boolean {
  return remote !== '.' && !urls.has(remote) && !/[:/\\]/.test(remote)
}

/** The user's own choice, unless it is where a plain push puts the branch before its fork is known. */
function hasChosenUpstream(
  route: PushRoute,
  forkBranch: string,
  mainUrl: string | undefined
): boolean {
  const { branch, remote, merge } = route
  if (remote === undefined || merge === undefined || leadsNowhere(route, remote)) {
    return false
  }
  const isStrayPush =
    mainUrl !== undefined &&
    reachesRepository(route, remote, mainUrl) &&
    [forkBranch, branch].some((name) => merge === `refs/heads/${name}`)
  return !isStrayPush
}

/** Only pushes are refused: fetch, pull and status still use the branch's own remote. */
function planRefusal(route: PushRoute): PushRouteWrites {
  const { pushRemote } = route
  const standIn = unavailableForkName(route)
  return pushRemote === standIn || (pushRemote !== undefined && !leadsNowhere(route, pushRemote))
    ? {}
    : { pushRemote: standIn }
}

function pushDefaultReaches(
  { pushDefault, urls, pushUrls }: PushRoute,
  repositoryUrl: string | undefined
): boolean {
  return (
    pushDefault !== undefined &&
    repositoryUrl !== undefined &&
    sameGitHubRemoteUrl(
      pushUrls.get(pushDefault) ?? urls.get(pushDefault) ?? pushDefault,
      repositoryUrl
    )
  )
}

function planForkRoute(
  route: PushRoute,
  { branchName, remoteUrl }: ForkBranch,
  mainUrl: string | undefined
): PushRouteWrites {
  const { remote, merge, pushRemote } = route
  const reachesFork =
    remote !== undefined && merge !== undefined && reachesRepository(route, remote, remoteUrl)
  if (!reachesFork) {
    if (hasChosenUpstream(route, branchName, mainUrl)) {
      return {}
    }
    // Checking an unknown host can use the network, so setup does that and lifts the refusal.
    if (!isPushTargetHostInUse(route.urls.values(), remoteUrl)) {
      return planRefusal(route)
    }
  }
  const destination = reachesFork ? remote : remoteUrl
  const wanted = pushDefaultReaches(route, mainUrl) ? destination : null
  const replaces = pushRemote === undefined ? wanted !== null : leadsNowhere(route, pushRemote)
  return {
    ...(reachesFork ? {} : { remote: destination, merge: `refs/heads/${branchName}` }),
    ...(replaces && pushRemote !== wanted ? { pushRemote: wanted } : {})
  }
}

// Writes keep the given order: `merge` without `remote` would still push to the default remote.
async function writePushRoute(
  execGit: GitRemoteExec,
  worktreePath: string,
  branch: string,
  writes: PushRouteWrites
): Promise<void> {
  for (const [key, value] of Object.entries(writes)) {
    const name = `branch.${branch}.${key}`
    const args = value === null ? ['--unset-all', name] : ['--replace-all', name, value]
    await retryOnGitLockContention(() => execGit(['config', '--local', ...args], worktreePath))
  }
}

export type ForkPushRouteContext = {
  execGit: GitRemoteExec
  worktreePath: string
  queueConfig: ForkRemoteConfigQueue
  /** The remote of the repository that owns the pull request. */
  findMainRemote: () => Promise<string>
  validate: (target: GitPushTarget) => Promise<unknown>
}

/** Points the branch at its fork before the fork's remote exists, so a plain push never reaches the main repository. */
export async function routeBranchPushToFork(
  { execGit, worktreePath, queueConfig, findMainRemote, validate }: ForkPushRouteContext,
  target: GitPushTarget
): Promise<void> {
  const { remoteUrl, branchName } = target
  if (!remoteUrl) {
    return
  }
  const route = await readPushRoute(execGit, worktreePath)
  if (!route || !doesBranchOwnPushTargetSync({ currentBranch: route.branch, pushTarget: target })) {
    return
  }
  // Most branches have neither setting, and then the main repository's address decides nothing.
  const needsMainUrl =
    route.pushDefault !== undefined ||
    (route.remote !== undefined && !reachesRepository(route, route.remote, remoteUrl))
  const mainRemote = needsMainUrl ? await findMainRemote().catch(() => undefined) : undefined
  const mainUrl = mainRemote === undefined ? undefined : route.urls.get(mainRemote)
  const plan = (current: PushRoute) => planForkRoute(current, { branchName, remoteUrl }, mainUrl)
  if (Object.keys(plan(route)).length === 0) {
    return
  }
  await validate(target)
  await queueConfig(async () => {
    const current = await readPushRoute(execGit, worktreePath)
    if (current?.branch === route.branch) {
      await writePushRoute(execGit, worktreePath, route.branch, plan(current))
    }
  })
}

/** Refuses plain pushes of a fork's branch while Orca doesn't know the fork's address. */
export async function refusePushUntilForkIsKnown({
  execGit,
  worktreePath,
  queueConfig
}: ForkPushRouteContext): Promise<void> {
  await queueConfig(async () => {
    const route = await readPushRoute(execGit, worktreePath)
    if (route) {
      await writePushRoute(execGit, worktreePath, route.branch, planRefusal(route))
    }
  })
}

/** Undoes the two above once the branch no longer belongs to that fork. */
export async function releaseForkPushRoute(
  { execGit, worktreePath, queueConfig }: ForkPushRouteContext,
  previous: GitPushTarget | undefined,
  nextForkPending = false
): Promise<void> {
  await queueConfig(async () => {
    const route = await readPushRoute(execGit, worktreePath, previous?.localBranchName)
    if (!route) {
      return
    }
    const { remote, merge, pushRemote, urls } = route
    const isPreviousFork = (value: string) =>
      previous?.remoteUrl !== undefined && reachesRepository(route, value, previous.remoteUrl)
    // A named remote is an upstream that setup finished; Git's own rules cover it.
    const ownsRemote = remote !== undefined && !urls.has(remote) && isPreviousFork(remote)
    const standIn = unavailableForkName(route)
    const ownsPushRemote =
      pushRemote === undefined ? ownsRemote : pushRemote === standIn || isPreviousFork(pushRemote)
    const next = nextForkPending ? standIn : undefined
    await writePushRoute(execGit, worktreePath, route.branch, {
      ...(ownsPushRemote && pushRemote !== next ? { pushRemote: next ?? null } : {}),
      ...(ownsRemote ? { remote: null } : {}),
      ...(ownsRemote && merge !== undefined ? { merge: null } : {})
    })
  })
}

/** Setup replaces the branch's remote, so a push remote written beside it has to follow. */
export async function followForkRemoteRename(
  execGit: GitRemoteExec,
  worktreePath: string,
  branch: string,
  { remoteName, remoteUrl }: GitPushTarget
): Promise<void> {
  const route = await readPushRoute(execGit, worktreePath, branch)
  if (
    remoteUrl &&
    route?.pushRemote !== undefined &&
    route.pushRemote !== remoteName &&
    (leadsNowhere(route, route.pushRemote) || reachesRepository(route, route.pushRemote, remoteUrl))
  ) {
    await writePushRoute(execGit, worktreePath, branch, { pushRemote: remoteName })
  }
}
