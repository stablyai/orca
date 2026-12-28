import type { Repo } from '#shared/repository/repo-types'
import type { ManualRepoOrderEntry } from '#shared/ui-chrome/ui-chrome-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  applyRepoOrder,
  canonicalProjectOrdersEqual
} from '#shared/project-order-file/canonical-project-order'
import { getRepoRowIdentity } from './repo-host-identity'

export function captureBaseRepoOrderIdentities(repos: readonly Repo[]): readonly string[] {
  return repos.map(getRepoRowIdentity)
}

export function restoreBaseRepoOrder(
  repos: readonly Repo[],
  baseOrderIdentities: readonly string[]
): readonly Repo[] {
  if (baseOrderIdentities.length === 0 || repos.length <= 1) {
    return repos
  }
  const rankByIdentity = new Map<string, number>()
  for (let i = 0; i < baseOrderIdentities.length; i += 1) {
    rankByIdentity.set(baseOrderIdentities[i]!, i)
  }
  const ordered = repos
    .map((repo, index) => ({
      repo,
      index,
      rank: rankByIdentity.get(getRepoRowIdentity(repo))
    }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) {
        return a.index - b.index
      }
      if (a.rank === undefined) {
        return 1
      }
      if (b.rank === undefined) {
        return -1
      }
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ repo }) => repo)
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i] !== repos[i]) {
      return ordered
    }
  }
  return repos
}

export function preserveRepoArrayReference(
  candidate: readonly Repo[],
  current: readonly Repo[]
): readonly Repo[] {
  if (candidate === current) {
    return current
  }
  if (candidate.length !== current.length) {
    return candidate
  }
  for (let i = 0; i < candidate.length; i += 1) {
    if (candidate[i] !== current[i]) {
      return candidate
    }
  }
  return current
}

export function applyServerBaseOrderForHost(
  mergedRepos: readonly Repo[],
  fetchedHostRepos: readonly Repo[],
  hostId: string
): readonly Repo[] {
  const rankByIdentity = new Map<string, number>()
  for (let i = 0; i < fetchedHostRepos.length; i += 1) {
    rankByIdentity.set(getRepoRowIdentity(fetchedHostRepos[i]!), i)
  }
  if (rankByIdentity.size <= 1) {
    return mergedRepos
  }
  const hostReposInServerOrder = mergedRepos
    .filter((repo) => getRepoExecutionHostId(repo) === hostId)
    .map((repo, index) => ({
      repo,
      index,
      rank: rankByIdentity.get(getRepoRowIdentity(repo))
    }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) {
        return a.index - b.index
      }
      if (a.rank === undefined) {
        return 1
      }
      if (b.rank === undefined) {
        return -1
      }
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ repo }) => repo)
  let cursor = 0
  const reordered = mergedRepos.map((repo) =>
    getRepoExecutionHostId(repo) === hostId ? hostReposInServerOrder[cursor++]! : repo
  )
  return preserveRepoArrayReference(reordered, mergedRepos)
}

export function applyRepoOrderPreservingCurrentRef(
  baseRepos: readonly Repo[],
  currentRepos: readonly Repo[],
  manualOrder: readonly ManualRepoOrderEntry[] | null | undefined,
  canonicalOrder: readonly string[] | null | undefined
): readonly Repo[] {
  return preserveRepoArrayReference(
    applyRepoOrder(baseRepos, manualOrder, canonicalOrder),
    currentRepos
  )
}

export function webCanonicalOrderUpdate(
  state: { canonicalProjectOrder: readonly string[]; canonicalProjectOrderActive: boolean },
  canonicalProjectOrder: readonly string[],
  canonicalProjectOrderActive = false
): { canonicalProjectOrder?: readonly string[]; canonicalProjectOrderActive?: boolean } {
  return state.canonicalProjectOrderActive === canonicalProjectOrderActive &&
    canonicalProjectOrdersEqual(state.canonicalProjectOrder, canonicalProjectOrder)
    ? {}
    : { canonicalProjectOrder, canonicalProjectOrderActive }
}

export function projectUpdatedReposWithBaseOrder(
  nextRepos: readonly Repo[],
  state: {
    repos: readonly Repo[]
    baseRepoOrderIdentities: readonly string[]
    manualRepoOrder: readonly ManualRepoOrderEntry[] | null | undefined
    canonicalProjectOrder: readonly string[] | null | undefined
  }
): { repos: readonly Repo[]; baseRepoOrderIdentities: readonly string[] } {
  const nextBaseRepos = restoreBaseRepoOrder(nextRepos, state.baseRepoOrderIdentities)
  return {
    repos: applyRepoOrderPreservingCurrentRef(
      nextBaseRepos,
      state.repos,
      state.manualRepoOrder,
      state.canonicalProjectOrder
    ),
    baseRepoOrderIdentities: captureBaseRepoOrderIdentities(nextBaseRepos)
  }
}
