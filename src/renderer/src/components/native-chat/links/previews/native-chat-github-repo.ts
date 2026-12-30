import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import {
  readRepoSlugCache,
  REPO_SLUG_FAILURE_TTL_MS,
  repoSlugCacheKey
} from '@/lib/workspace/catalog/repo-slug-cache'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { FILE_LINK_CONTEXT_INPUT_KEYS } from '../actions/native-chat-file-link-context'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import {
  authorityKey,
  parseHostAuthorityKey
} from '../../../../../../shared/execution-host/host-authority'
import { githubPreviewRepoAuthorityKey } from './native-chat-github-route-repo'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  isUnresolvedOwnerHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  githubHostFromIdentityKey,
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../../../shared/github/repositories/repository-identity-key'
import {
  githubReferenceRepo,
  type GitHubRepoReference
} from '../../../../../../shared/github/markdown/github-reference-links'

export type NativeChatGitHubRepo = {
  repo: Repo
  /** Origin then upstream identity keys; main answers previews for any repo on their hosts. */
  identityKeys: readonly string[]
  /** Where bare `#123` points, using the project's GitHub issue source. */
  referenceRepo: GitHubRepoReference | null
  linkQualifiedGitHubReferences?: boolean
}

function readCachedOriginKey(repo: Repo | null): string | null {
  const cacheKey = repo ? repoSlugCacheKey(repo) : null
  const cached = cacheKey ? readRepoSlugCache(cacheKey) : null
  return cached?.hit ? cached.value : null
}

type ReferenceSourceLookup = {
  originKey: string | null
  expiresAt: number
  /** Undefined means the read failed and can be retried. */
  request: Promise<string | null | undefined>
}

export const ISSUE_SOURCE_TTL_MS = 30_000
const issueSourceLookups = new WeakMap<Repo, ReferenceSourceLookup>()

function requestIssueSource(
  repo: Repo,
  originKey: string | null,
  recheck = false
): Promise<string | null | undefined> {
  const lookup = issueSourceLookups.get(repo)
  if (
    lookup?.originKey === originKey &&
    (lookup.expiresAt === Infinity || (!recheck && lookup.expiresAt > Date.now()))
  ) {
    return lookup.request
  }
  const authority = parseHostAuthorityKey(githubPreviewRepoAuthorityKey(repo))
  if (!authority) {
    return Promise.resolve(undefined)
  }
  const { target, at } = hostRouteForAuthority(authority)
  const request = callRuntimeRpc(
    target,
    'github.repoIssueSource',
    { repo: `id:${repo.id}`, repoHostId: at, confirmNoGitHubRemote: true },
    { background: true, timeoutMs: 30_000 }
  )
    .then((source) => {
      // A null alone can also mean signed out, including on an older runtime.
      if (source === 'no-github-remote') {
        return null
      }
      return source ? githubRepoIdentityKey(source) : undefined
    })
    .finally(() => {
      entry.expiresAt = Date.now() + ISSUE_SOURCE_TTL_MS
    })
  const entry = { originKey, expiresAt: Infinity, request }
  issueSourceLookups.set(repo, entry)
  return request
}

// A short link may use only the owning runtime's verified answer, never preview aliases.
export function verifiedProjectSource(repo: Repo, recheck = false) {
  return requestIssueSource(repo, readCachedOriginKey(repo), recheck).catch(() => undefined)
}

function resolveReferenceSource(repo: Repo, originKey: string) {
  return requestIssueSource(repo, originKey).catch((error: unknown) => {
    // Older mobile peers may deny an unknown method at their allowlist.
    if (
      isMethodMissing(error, HOSTS_BEFORE.v1_4_288) ||
      (error instanceof RuntimeRpcCallError && error.code === 'forbidden')
    ) {
      return repoUpstreamIdentityKey(repo, originKey) ?? originKey
    }
    return undefined
  })
}

type NativeChatRepoState = Pick<
  AppState,
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'floatingWorkspacePath'
> &
  WorktreeRuntimeOwnerState

function resolveNativeChatRepo(
  state: NativeChatRepoState,
  worktreeId: string | undefined,
  pinnedHostId: ExecutionHostId | undefined
): Repo | null {
  // The same owner the chat's file links route to; twins on other hosts must not answer for it.
  const hostId = worktreeId
    ? (pinnedHostId ?? getKnownExecutionHostIdForWorktree(state, worktreeId))
    : null
  if (!worktreeId || !hostId || isUnresolvedOwnerHostId(hostId)) {
    return null
  }
  const worktree = findKnownWorktreeById(state, worktreeId, hostId)
  if (!worktree) {
    return null
  }
  const owner = resolveOwner(state, { workspaceId: worktreeId, hostId: pinnedHostId })
  if (owner.kind !== 'resolved') {
    return null
  }
  const owners = state.repos.filter(
    (candidate) =>
      candidate.id === worktree.repoId &&
      githubPreviewRepoAuthorityKey(candidate) === authorityKey(owner.owner)
  )
  const found = owners.length === 1 ? owners[0] : null
  return found && (!found.kind || found.kind === 'git') ? found : null
}

/** `hostId` pins the workspace's host when the caller knows it, over the active selection's twin. */
export function createNativeChatRepoSelector(
  worktreeId: string | undefined,
  hostId?: ExecutionHostId
) {
  let inputs: unknown[] | null = null
  let repo: Repo | null = null
  // Retained chats all subscribe; unrelated store writes must not re-resolve the owner or scan repos.
  return (state: NativeChatRepoState): Repo | null => {
    if (!inputs || FILE_LINK_CONTEXT_INPUT_KEYS.some((key, i) => state[key] !== inputs?.[i])) {
      inputs = FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
      repo = resolveNativeChatRepo(state, worktreeId, hostId)
    }
    return repo
  }
}

/** The git repo behind the chat's workspace, with its GitHub remotes once resolved. */
export function useNativeChatGitHubRepo(
  worktreeId: string | undefined,
  isVisible: boolean,
  hostId?: ExecutionHostId
): NativeChatGitHubRepo | null {
  const selectRepo = useMemo(
    () => createNativeChatRepoSelector(worktreeId, hostId),
    [worktreeId, hostId]
  )
  const repo = useAppStore(selectRepo)
  const needsIssueSource = !!repo && repo.issueSourcePreference !== 'origin'
  const [resolved, setResolved] = useState(() => ({
    repo,
    originKey: readCachedOriginKey(repo),
    failed: false
  }))
  const originKey = resolved.repo === repo ? resolved.originKey : readCachedOriginKey(repo)
  const failed = resolved.repo === repo && resolved.failed
  const [issueSource, setIssueSource] = useState<{
    repo: Repo
    originKey: string
    sourceKey: string | null
    retryNeeded: boolean
  } | null>(null)
  const currentIssueSource =
    issueSource?.repo === repo && issueSource.originKey === originKey ? issueSource : null
  const issueSourceKey = currentIssueSource?.sourceKey ?? null
  const retryIssueSource = currentIssueSource?.retryNeeded === true

  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!repo) {
      return
    }
    let cancelled = false
    void resolveRepoSlug(repo).then((key) => {
      if (!cancelled) {
        setResolved({ repo, originKey: key, failed: !key })
      }
    })
    return () => {
      cancelled = true
    }
  }, [repo, attempt])

  useEffect(() => {
    if (!isVisible || !repo || !originKey || !needsIssueSource) {
      return
    }
    let cancelled = false
    void resolveReferenceSource(repo, originKey).then((sourceKey) => {
      if (!cancelled) {
        setIssueSource({
          repo,
          originKey,
          sourceKey: sourceKey ?? null,
          retryNeeded: sourceKey === undefined
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [isVisible, repo, originKey, needsIssueSource])

  useEffect(() => {
    if (!isVisible || !repo || !originKey || !needsIssueSource || !retryIssueSource) {
      return
    }
    let cancelled = false
    const retry = setTimeout(() => {
      void resolveReferenceSource(repo, originKey).then((sourceKey) => {
        if (!cancelled) {
          setIssueSource({ repo, originKey, sourceKey: sourceKey ?? null, retryNeeded: false })
        }
      })
    }, ISSUE_SOURCE_TTL_MS)
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [isVisible, repo, originKey, needsIssueSource, retryIssueSource])

  // A failed origin lookup is cached briefly; ask again once it expires so cards recover.
  useEffect(() => {
    if (!failed) {
      return
    }
    const retry = setTimeout(() => setAttempt((value) => value + 1), REPO_SLUG_FAILURE_TTL_MS)
    return () => clearTimeout(retry)
  }, [failed, attempt])

  return useMemo(() => {
    if (!repo || !originKey) {
      return null
    }
    const upstreamKey = repoUpstreamIdentityKey(repo, originKey)
    const identityKeys =
      upstreamKey && upstreamKey !== originKey ? [originKey, upstreamKey] : [originKey]
    return {
      repo,
      identityKeys,
      referenceRepo: githubReferenceRepo(needsIssueSource ? issueSourceKey : originKey),
      linkQualifiedGitHubReferences:
        needsIssueSource &&
        issueSourceKey === null &&
        !githubHostFromIdentityKey(upstreamKey ?? originKey)
    }
  }, [repo, originKey, needsIssueSource, issueSourceKey])
}

export function githubLinkBelongsToRepo(
  repo: NativeChatGitHubRepo,
  slug: { owner: string; repo: string; host?: string }
): boolean {
  return repo.identityKeys.includes(githubRepoIdentityKey(slug))
}

/** A link to any repo on a host the chat repo's remotes use, which main answers previews for. */
export function githubLinkOnRepoHost(
  repo: NativeChatGitHubRepo,
  slug: { owner: string; repo: string; host?: string }
): boolean {
  const host = githubHostFromIdentityKey(githubRepoIdentityKey(slug))
  return repo.identityKeys.some((key) => githubHostFromIdentityKey(key) === host)
}
