import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../src/shared/github/repositories/repository-identity'
import { getGitRemoteProviderIdentity } from '../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { getTaskRepoProjectKey } from '../../../../src/shared/work-items/task-repo-selection'
import { githubPrRepoSlugSchema } from '../../source-control/review/github-operations/github-pr-read-reply-schema'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  gitHubOriginSource,
  hasGitHubIssueSourceChoice,
  sameGitHubOwnerRepo
} from '../item-detail/mobile-tasks-reviewer-linear'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitHubRepoSlugCacheEntry } from '../project-board/github-project-repo-match'
import { githubProjectRepoSlugRead } from '../project-board/mobile-task-project-board-operations'

const githubCreateRepoIssueSourceRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.create-repo-issue-source',
    method: 'github.repoIssueSource',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('github-create-repo-issue-source', githubPrRepoSlugSchema)
  })
)

type ProbeEntry = { status: 'resolved'; sources: GitHubRepoSources | null } | { status: 'failed' }

const EMPTY_ENTRIES: Record<string, ProbeEntry> = {}

function resolveKnownRepoOrigin(
  repo: Pick<RepoSummary, 'id' | 'path' | 'gitRemoteIdentity'>,
  slugCache?: Readonly<Record<string, GitHubRepoSlugCacheEntry | undefined>>
): GitHubOwnerRepo | null {
  const cached = slugCache?.[repo.id]
  if (cached && cached.path === repo.path && cached.repository) {
    return cached.repository
  }
  // deriveGitRemoteIdentity prefers `upstream` over `origin`, so only an `origin` remote names this checkout's fork.
  if (repo.gitRemoteIdentity?.remoteName === 'origin') {
    const identity = getGitRemoteProviderIdentity(repo)
    if (identity) {
      return {
        owner: identity.owner,
        repo: identity.repo,
        ...(identity.host ? { host: identity.host } : {})
      }
    }
  }
  return null
}

function canBorrowTwinForkUpstream(
  repo: Pick<RepoSummary, 'gitRemoteIdentity'>,
  repoOrigin: GitHubOwnerRepo,
  twinSources: GitHubRepoSources
): boolean {
  if (!repo.gitRemoteIdentity) {
    return false
  }
  if (!hasGitHubIssueSourceChoice(twinSources)) {
    if (repo.gitRemoteIdentity.remoteName === 'origin') {
      return true
    }
    if (repo.gitRemoteIdentity.remoteName === 'upstream') {
      const upstreamIdentity = getGitRemoteProviderIdentity(repo)
      return Boolean(upstreamIdentity && sameGitHubOwnerRepo(upstreamIdentity, repoOrigin))
    }
    return false
  }
  if (repo.gitRemoteIdentity.remoteName !== 'upstream') {
    return false
  }
  const upstreamIdentity = getGitRemoteProviderIdentity(repo)
  return Boolean(
    upstreamIdentity && sameGitHubOwnerRepo(upstreamIdentity, twinSources.upstreamCandidate)
  )
}

function findMatchingTwinForOrigin(
  repo: RepoSummary,
  repoOrigin: GitHubOwnerRepo,
  selectedHostedRepos: readonly RepoSummary[],
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>>
): GitHubRepoSources | undefined {
  const projectKey = getTaskRepoProjectKey(repo)
  for (const candidate of selectedHostedRepos) {
    if (candidate.id === repo.id || getTaskRepoProjectKey(candidate) !== projectKey) {
      continue
    }
    const sources = githubRepoSources[candidate.id]
    if (!sources) {
      continue
    }
    const twinOrigin = gitHubOriginSource(sources)
    if (
      twinOrigin &&
      sameGitHubOwnerRepo(repoOrigin, twinOrigin) &&
      canBorrowTwinForkUpstream(repo, repoOrigin, sources)
    ) {
      return sources
    }
  }
  return undefined
}

/** Borrow another read checkout's GitHub sources only when both checkouts share the same origin (and fork upstream). */
export function findMatchingTwinGitHubSources(
  repo: RepoSummary,
  selectedHostedRepos: readonly RepoSummary[],
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>>,
  slugCache?: Readonly<Record<string, GitHubRepoSlugCacheEntry | undefined>>
): GitHubRepoSources | undefined {
  const repoOrigin = resolveKnownRepoOrigin(repo, slugCache)
  if (!repoOrigin) {
    return undefined
  }
  return findMatchingTwinForOrigin(repo, repoOrigin, selectedHostedRepos, githubRepoSources)
}

type TwinLookup = {
  selectedHostedRepos: readonly RepoSummary[]
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>>
}

async function resolveCreateRepoGitHubSourcesFromHost(
  client: RpcClient,
  repo: RepoSummary,
  getLookup: () => TwinLookup
): Promise<GitHubRepoSources | null> {
  const [originReply, upstreamReply] = await Promise.all([
    githubCreateRepoIssueSourceRead.request(
      client,
      { repo: `id:${repo.id}`, preference: 'origin' },
      { timeoutMs: 15_000 }
    ),
    githubCreateRepoIssueSourceRead.request(
      client,
      { repo: `id:${repo.id}`, preference: 'upstream' },
      { timeoutMs: 15_000 }
    )
  ])
  if (
    (!originReply.ok &&
      isMobileMethodUnavailableError(originReply.error.code, originReply.error.message)) ||
    (!upstreamReply.ok &&
      isMobileMethodUnavailableError(upstreamReply.error.code, upstreamReply.error.message))
  ) {
    const slugReply = await githubProjectRepoSlugRead.request(
      client,
      { repo: `id:${repo.id}` },
      { timeoutMs: 15_000 }
    )
    const origin = githubProjectRepoSlugRead.interpret(slugReply)
    if (!origin) {
      return null
    }
    const lookup = getLookup()
    return (
      findMatchingTwinForOrigin(
        repo,
        origin,
        lookup.selectedHostedRepos,
        lookup.githubRepoSources
      ) ?? {
        issues: origin,
        prs: origin,
        originCandidate: origin,
        upstreamCandidate: null
      }
    )
  }

  const origin = githubCreateRepoIssueSourceRead.interpret(originReply)
  const upstream = githubCreateRepoIssueSourceRead.interpret(upstreamReply)
  const hasDistinctUpstream = Boolean(origin && upstream && !sameGitHubOwnerRepo(origin, upstream))
  return {
    issues:
      hasDistinctUpstream && repo.issueSourcePreference !== 'origin'
        ? upstream
        : (origin ?? upstream),
    prs: hasDistinctUpstream ? upstream : (origin ?? upstream),
    originCandidate: origin,
    upstreamCandidate: hasDistinctUpstream ? upstream : null
  }
}

function dropFailedEntries(entries: Record<string, ProbeEntry>): Record<string, ProbeEntry> {
  const resolved = Object.entries(entries).filter(([, entry]) => entry.status === 'resolved')
  if (resolved.length === Object.keys(entries).length) {
    return entries
  }
  return resolved.length === 0 ? EMPTY_ENTRIES : Object.fromEntries(resolved)
}

type ProbeState = { client: RpcClient | null; entries: Record<string, ProbeEntry> }

/** Resolves an unread create-target checkout's own GitHub origin/upstream while New issue is open. */
export function useCreateRepoGitHubSources(args: {
  visible: boolean
  client: RpcClient | null
  createSource: TaskProvider
  selectedCreateRepo: RepoSummary | null
  selectedCreateGitHubSources: GitHubRepoSources | undefined
  selectedHostedRepos: readonly RepoSummary[]
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>>
}): GitHubRepoSources | undefined {
  const {
    visible,
    client,
    createSource,
    selectedCreateRepo,
    selectedCreateGitHubSources,
    selectedHostedRepos,
    githubRepoSources
  } = args
  const [probeState, setProbeState] = useState<ProbeState>(() => ({
    client,
    entries: EMPTY_ENTRIES
  }))
  if (probeState.client !== client) {
    setProbeState({ client, entries: EMPTY_ENTRIES })
  } else if (!visible && probeState.entries !== EMPTY_ENTRIES) {
    const pruned = dropFailedEntries(probeState.entries)
    if (pruned !== probeState.entries) {
      setProbeState({ client, entries: pruned })
    }
  }
  const twinLookupRef = useRef<TwinLookup>({ selectedHostedRepos, githubRepoSources })
  const selectedRepoRef = useRef<RepoSummary | null>(selectedCreateRepo)
  useLayoutEffect(() => {
    twinLookupRef.current = { selectedHostedRepos, githubRepoSources }
    selectedRepoRef.current = selectedCreateRepo
  }, [githubRepoSources, selectedCreateRepo, selectedHostedRepos])

  const probeKey = selectedCreateRepo
    ? [
        selectedCreateRepo.id,
        selectedCreateRepo.path,
        selectedCreateRepo.executionHostId ?? '',
        selectedCreateRepo.gitRemoteIdentity?.remoteName ?? '',
        selectedCreateRepo.gitRemoteIdentity?.canonicalKey ?? ''
      ].join('\0')
    : null
  const activeEntries = probeState.client === client ? probeState.entries : EMPTY_ENTRIES
  const cachedEntry = probeKey !== null ? activeEntries[probeKey] : undefined
  const needsProbe = Boolean(
    visible &&
    client &&
    createSource === 'github' &&
    selectedCreateRepo &&
    selectedCreateGitHubSources === undefined &&
    probeKey !== null &&
    cachedEntry === undefined
  )

  useEffect(() => {
    const repo = selectedRepoRef.current
    if (!needsProbe || !client || !repo || !probeKey) {
      return
    }
    let cancelled = false
    const record = (entry: ProbeEntry) => {
      if (cancelled) {
        return
      }
      setProbeState((current) =>
        current.client !== client
          ? current
          : { client, entries: { ...current.entries, [probeKey]: entry } }
      )
    }
    void resolveCreateRepoGitHubSourcesFromHost(client, repo, () => twinLookupRef.current).then(
      (sources) => record({ status: 'resolved', sources }),
      () => record({ status: 'failed' })
    )
    return () => {
      cancelled = true
    }
  }, [client, needsProbe, probeKey])

  if (selectedCreateGitHubSources !== undefined) {
    return selectedCreateGitHubSources
  }
  return cachedEntry?.status === 'resolved' ? (cachedEntry.sources ?? undefined) : undefined
}
