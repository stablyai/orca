import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { taskSourceRuntimeTarget } from '../task-source-runtime-target'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import {
  type TaskSourceContext,
  getTaskSourceCacheScope
} from '../../../../../shared/work-items/task-source-context'

import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '../../workspace/creation/new-workspace'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import { resolveGitHubWorkItemIdentity } from '../../../../../shared/new-workspace/github-work-item-identity'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'

export type SmartGitHubSubmitIntent =
  | {
      kind: 'link'
      owner: string
      repo: string
      host?: string
      number: number
      type: 'issue' | 'pr'
    }
  | {
      kind: 'hash-number'
      number: number
    }

export type SmartGitHubSubmitResolution = {
  workspaceName: string
  displayName: string
  linkedWorkItem: LinkedWorkItemSummary
  linkedIssueNumber: number | null
  linkedPR: number | null
  baseBranch?: string
  compareBaseRef?: string
  pushTarget?: GitPushTarget
  branchNameOverride?: string
}

export type SmartGitHubSubmitLookup = {
  repoId: string
  repoPath: string
  sourceContext?: TaskSourceContext | null
  intent: SmartGitHubSubmitIntent
  /** A submit or pasted link may start a stopped WSL distro; typing never does (E9). */
  wakeWslDistro?: boolean
  isCancelled?: () => boolean
  workItem: (args: {
    repoPath: string
    repoId: string
    sourceContext?: TaskSourceContext | null
    number: number
    wakeWslDistro?: boolean
  }) => Promise<GitHubWorkItem | null>
  workItemByOwnerRepo: (args: {
    repoPath: string
    repoId: string
    sourceContext?: TaskSourceContext | null
    owner: string
    repo: string
    host?: string
    number: number
    type: 'issue' | 'pr'
    wakeWslDistro?: boolean
  }) => Promise<GitHubWorkItem | null>
}

const SMART_GITHUB_SUBMIT_LOOKUP_TTL_MS = 60_000
const SMART_GITHUB_SUBMIT_LOOKUP_CACHE_MAX_ENTRIES = 128
const GITHUB_ITEM_URL_RE = /https?:\/\/[^\s/]+\/\S+/i
const TRAILING_GITHUB_ITEM_URL_PUNCTUATION_RE = /[),.;\]}]+$/

type SmartGitHubSubmitLookupCacheEntry = {
  expiresAt: number
  promise: Promise<GitHubWorkItem | null>
  /** A passive read still in flight, which a stopped distro may refuse. */
  passivePending?: boolean
}

const smartGitHubSubmitLookupCache = new Map<string, SmartGitHubSubmitLookupCacheEntry>()

function pruneSmartGitHubSubmitLookupCache(now: number): void {
  for (const [key, entry] of smartGitHubSubmitLookupCache) {
    if (entry.expiresAt <= now) {
      smartGitHubSubmitLookupCache.delete(key)
    }
  }
  while (smartGitHubSubmitLookupCache.size > SMART_GITHUB_SUBMIT_LOOKUP_CACHE_MAX_ENTRIES) {
    const oldestKey = smartGitHubSubmitLookupCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    smartGitHubSubmitLookupCache.delete(oldestKey)
  }
}

export function getSmartGitHubSubmitIntent(input: string): SmartGitHubSubmitIntent | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  const link = parseGitHubIssueOrPRLink(trimmed) ?? parseGitHubIssueOrPRLinkFromText(trimmed)
  if (link) {
    return {
      kind: 'link',
      owner: link.slug.owner,
      repo: link.slug.repo,
      ...(link.slug.host ? { host: link.slug.host } : {}),
      number: link.number,
      type: link.type
    }
  }

  if (/^#\d+$/.test(trimmed)) {
    return {
      kind: 'hash-number',
      number: Number.parseInt(trimmed.slice(1), 10)
    }
  }

  return null
}

function parseGitHubIssueOrPRLinkFromText(
  input: string
): ReturnType<typeof parseGitHubIssueOrPRLink> {
  const match = GITHUB_ITEM_URL_RE.exec(input)
  return match
    ? parseGitHubIssueOrPRLink(match[0].replace(TRAILING_GITHUB_ITEM_URL_PUNCTUATION_RE, ''))
    : null
}

function getSmartGitHubSubmitLookupCacheKey({
  repoId,
  repoPath,
  sourceContext,
  intent
}: {
  repoId: string
  repoPath: string
  sourceContext?: TaskSourceContext | null
  intent: SmartGitHubSubmitIntent
}): string {
  const sourceScope = sourceContext ? getTaskSourceCacheScope(sourceContext) : 'default'
  const repoScope = `${sourceScope}:${repoId}:${repoPath}`
  if (intent.kind === 'hash-number') {
    return `${repoScope}:hash:${intent.number}`
  }
  return `${repoScope}:link:${githubRepoIdentityKey(intent)}:${intent.type}:${intent.number}`
}

export function lookupSmartGitHubSubmitItem(
  lookup: SmartGitHubSubmitLookup
): Promise<GitHubWorkItem | null> {
  const { repoId, repoPath, sourceContext, intent, wakeWslDistro, workItem, workItemByOwnerRepo } =
    lookup
  const key = getSmartGitHubSubmitLookupCacheKey({ repoId, repoPath, sourceContext, intent })
  const wake = wakeWslDistro ? { wakeWslDistro: true } : {}
  const now = Date.now()
  pruneSmartGitHubSubmitLookupCache(now)
  const cached = smartGitHubSubmitLookupCache.get(key)
  if (cached && cached.expiresAt > now) {
    if (!wakeWslDistro || !cached.passivePending) {
      return cached.promise
    }
    // Only local IPC carries wake permission. A refused passive read is evicted before this retry.
    if (intent.kind === 'hash-number') {
      if (taskSourceRuntimeTarget(sourceContext).kind === 'environment') {
        return cached.promise
      }
      return cached.promise.catch((error) => {
        if (!isWslDistroNotRunningRefusal(error) || lookup.isCancelled?.()) {
          throw error
        }
        return lookupSmartGitHubSubmitItem(lookup)
      })
    }
  }

  const promise =
    intent.kind === 'link'
      ? workItemByOwnerRepo({
          repoPath,
          repoId,
          sourceContext,
          owner: intent.owner,
          repo: intent.repo,
          ...(intent.host ? { host: intent.host } : {}),
          number: intent.number,
          type: intent.type,
          ...wake
        })
      : workItem({
          repoPath,
          repoId,
          sourceContext,
          number: intent.number,
          ...wake
        })
  const stampedPromise = promise.then((item) => (item ? { ...item, repoId } : null))
  const entry: SmartGitHubSubmitLookupCacheEntry = {
    promise: stampedPromise,
    expiresAt: now + SMART_GITHUB_SUBMIT_LOOKUP_TTL_MS,
    passivePending: !wakeWslDistro
  }
  smartGitHubSubmitLookupCache.set(key, entry)
  void stampedPromise.then(
    () => {
      entry.passivePending = false
    },
    () => {}
  )
  pruneSmartGitHubSubmitLookupCache(now)
  // Deduplicate transient failures only in flight; do not poison immediate retries for the cache TTL.
  void stampedPromise.catch(() => {
    if (smartGitHubSubmitLookupCache.get(key)?.promise === stampedPromise) {
      smartGitHubSubmitLookupCache.delete(key)
    }
  })
  return stampedPromise
}

export function getSmartGitHubSubmitResolution(
  item: Pick<GitHubWorkItem, 'number' | 'title' | 'type' | 'url'>
): SmartGitHubSubmitResolution {
  const identity = resolveGitHubWorkItemIdentity(item)
  const normalizedItem = { ...item, type: identity.type, number: identity.number }
  const { seedName: workspaceName, displayName } = getLinkedWorkItemWorkspaceName(normalizedItem)
  const linkedWorkItem: LinkedWorkItemSummary = {
    type: identity.type,
    number: identity.number,
    title: item.title,
    url: item.url
  }

  return {
    workspaceName,
    displayName,
    linkedWorkItem,
    linkedIssueNumber: identity.type === 'issue' ? identity.number : null,
    linkedPR: identity.type === 'pr' ? identity.number : null
  }
}
