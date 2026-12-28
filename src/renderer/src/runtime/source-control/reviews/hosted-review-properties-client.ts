import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeGhAccountBinding } from '#shared/github/accounts/account-binding'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult,
  HostedReviewReviewerCandidates
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY
} from '#shared/source-control/runtime/source-control-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '../../rpc/compatibility/runtime-capability-proof'
import { forgeCredentialTarget } from '../forge/forge-credential-target'

/** The owner's server predates the method; callers keep their older working actions. */
export class HostedReviewUpdateRequiredError extends Error {}

type HostedReviewPropertiesMethod =
  | 'hostedReview.properties'
  | 'hostedReview.labelCandidates'
  | 'hostedReview.reviewerCandidates'
  | 'github.markPRDraft'

async function callHostedReview<TResult>(
  repo: Repo,
  method: HostedReviewPropertiesMethod,
  params: unknown,
  requiredCapability: RuntimeCapability,
  updateRequired: string,
  background = false
): Promise<TResult> {
  if (repo.kind === 'folder') {
    throw new Error('Select a Git repository before editing review properties.')
  }
  const target = forgeCredentialTarget({
    repoOwnerExecutionHostId: repo.executionHostId?.trim() || getRepoExecutionHostId(repo)
  })
  const timeoutMs = 30_000
  if (target.kind === 'local') {
    return callRuntimeRpc<TResult>(target, method, params, { timeoutMs, background })
  }
  const proof = await runtimeEnvironmentCapabilityProof(
    target.environmentId,
    requiredCapability,
    timeoutMs,
    { background }
  )
  if (!proof.supported) {
    throw new HostedReviewUpdateRequiredError(updateRequired)
  }
  return callRuntimeRpc<TResult>(target, method, params, {
    timeoutMs,
    background,
    expectedEnvironmentPairingRevision: proof.pairingRevision,
    expectedEnvironmentRuntimeId: proof.runtimeId
  })
}

export function readHostedReviewProperties(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewPropertiesResult> {
  return callHostedReview(
    repo,
    'hostedReview.properties',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
    'Reading review access requires a newer Orca server. Update the server and try again.',
    true
  )
}

const HOSTED_REVIEW_PROPERTIES_CACHE_MAX = 50
const HOSTED_REVIEW_PROPERTIES_TTL_MS = 300_000
const HOSTED_REVIEW_PROPERTIES_FALLBACK_TTL_MS = 30_000

export type HostedReviewAccess = HostedReviewPropertiesResult | 'legacy'

type HostedReviewPropertiesCacheEntry = {
  access: HostedReviewAccess | null
  error: boolean
  reviewVersion: string | null
  pendingVersion?: string | null
  retiredSeq?: number
  fetchedAt: number
  pending?: Promise<HostedReviewAccess | null>
}

export const hostedReviewPropertiesCache = new Map<string, HostedReviewPropertiesCacheEntry>()
const hostedReviewPropertiesListeners = new Map<string, Set<() => void>>()
let hostedReviewPropertiesRetirementSeq = 0

export function subscribeHostedReviewPropertiesKey(
  key: string | null,
  listener: () => void
): () => void {
  if (!key) {
    return () => {}
  }
  let listeners = hostedReviewPropertiesListeners.get(key)
  if (!listeners) {
    listeners = new Set()
    hostedReviewPropertiesListeners.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      hostedReviewPropertiesListeners.delete(key)
    }
  }
}

export function hasHostedReviewPropertiesSubscriber(key: string): boolean {
  return (hostedReviewPropertiesListeners.get(key)?.size ?? 0) > 0
}

function notifyHostedReviewPropertiesKey(key: string): void {
  hostedReviewPropertiesListeners.get(key)?.forEach((listener) => listener())
}

export function getHostedReviewPropertiesCacheKey(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): string {
  if (target.provider === 'github') {
    const gh = normalizeGhAccountBinding(repo.ghAccount)
    return JSON.stringify([
      getRepoExecutionHostId(repo),
      repo.id,
      'github',
      gh ? `${gh.host}:${gh.user}` : '',
      target.number,
      githubProjectHost(target.prRepo.host),
      target.prRepo.owner.toLowerCase(),
      target.prRepo.repo.toLowerCase()
    ])
  }
  return JSON.stringify([
    getRepoExecutionHostId(repo),
    repo.id,
    'gitlab',
    target.number,
    target.projectRef.host.toLowerCase(),
    target.projectRef.path.toLowerCase()
  ])
}

export function getHostedReviewPropertiesVersion(
  review:
    | (Pick<HostedReviewInfo, 'state'> & { updatedAt?: string | null; headSha?: string | null })
    | null
    | undefined
): { version: string; hasFreshnessStamp: boolean } {
  const updatedAt = review?.updatedAt?.trim() ?? ''
  const headSha = review?.headSha?.trim() ?? ''
  return {
    version: JSON.stringify([review?.state ?? '', updatedAt, headSha]),
    hasFreshnessStamp: Boolean(updatedAt || headSha)
  }
}

function writeHostedReviewPropertiesEntry(
  key: string,
  entry: HostedReviewPropertiesCacheEntry
): void {
  hostedReviewPropertiesCache.delete(key)
  hostedReviewPropertiesCache.set(key, entry)
  while (hostedReviewPropertiesCache.size > HOSTED_REVIEW_PROPERTIES_CACHE_MAX) {
    const oldest = hostedReviewPropertiesCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    hostedReviewPropertiesCache.delete(oldest)
    notifyHostedReviewPropertiesKey(oldest)
  }
  notifyHostedReviewPropertiesKey(key)
}

function touchHostedReviewPropertiesHit(key: string): HostedReviewPropertiesCacheEntry | undefined {
  const existing = hostedReviewPropertiesCache.get(key)
  if (!existing) {
    return undefined
  }
  hostedReviewPropertiesCache.delete(key)
  hostedReviewPropertiesCache.set(key, existing)
  return existing
}

export function readHostedReviewPropertiesCached(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  options: { reviewVersion: string; hasFreshnessStamp: boolean; force?: boolean }
): Promise<HostedReviewAccess | null> {
  const key = getHostedReviewPropertiesCacheKey(repo, target)
  const existing = options.force
    ? hostedReviewPropertiesCache.get(key)
    : touchHostedReviewPropertiesHit(key)
  const ttl = options.hasFreshnessStamp
    ? HOSTED_REVIEW_PROPERTIES_TTL_MS
    : HOSTED_REVIEW_PROPERTIES_FALLBACK_TTL_MS
  if (!options.force && existing) {
    if (existing.pending && existing.pendingVersion === options.reviewVersion) {
      return existing.pending
    }
    if (
      !existing.pending &&
      !existing.error &&
      existing.access !== null &&
      existing.reviewVersion === options.reviewVersion &&
      Date.now() - existing.fetchedAt < ttl
    ) {
      return Promise.resolve(existing.access)
    }
  }

  const previousAccess = existing?.access ?? null
  const previousReviewVersion = existing?.reviewVersion ?? null
  const previousFetchedAt = existing?.fetchedAt ?? 0
  const rawPromise = Promise.resolve().then(() => readHostedReviewProperties(repo, target))
  const request: Promise<HostedReviewAccess | null> = rawPromise
    .then(
      (access): HostedReviewAccess | null => {
        const current = hostedReviewPropertiesCache.get(key)
        if (current?.pending === request) {
          writeHostedReviewPropertiesEntry(key, {
            access,
            error: false,
            reviewVersion: options.reviewVersion,
            fetchedAt: Date.now()
          })
        }
        return access
      },
      (err: unknown): HostedReviewAccess | null => {
        const legacy = err instanceof HostedReviewUpdateRequiredError
        const current = hostedReviewPropertiesCache.get(key)
        if (current?.pending === request) {
          writeHostedReviewPropertiesEntry(key, {
            access: legacy ? 'legacy' : previousAccess,
            error: !legacy,
            reviewVersion: legacy ? options.reviewVersion : previousReviewVersion,
            fetchedAt: legacy ? Date.now() : previousFetchedAt
          })
          return legacy ? 'legacy' : previousAccess
        }
        return null
      }
    )
    .finally(() => {
      const current = hostedReviewPropertiesCache.get(key)
      if (current?.pending === request) {
        writeHostedReviewPropertiesEntry(key, {
          ...current,
          pending: undefined,
          pendingVersion: undefined
        })
      }
    })

  writeHostedReviewPropertiesEntry(key, {
    access: previousAccess,
    error: false,
    reviewVersion: previousReviewVersion,
    pendingVersion: options.reviewVersion,
    fetchedAt: previousFetchedAt,
    pending: request
  })
  return request
}

/** Forces a fresh cached-properties read (used by manual Refresh). */
export function refreshHostedReviewProperties(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  reviewVersion: string
): Promise<HostedReviewAccess | null> {
  return readHostedReviewPropertiesCached(repo, target, {
    reviewVersion,
    hasFreshnessStamp: true,
    force: true
  })
}

export function patchHostedReviewPropertiesLabels(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  labels: HostedReviewLabel[]
): void {
  const key = getHostedReviewPropertiesCacheKey(repo, target)
  const current = hostedReviewPropertiesCache.get(key)
  if (!current) {
    return
  }
  if (current.access && current.access !== 'legacy') {
    writeHostedReviewPropertiesEntry(key, {
      ...current,
      access: { ...current.access, labels },
      pending: undefined,
      pendingVersion: undefined,
      retiredSeq: current.pending ? ++hostedReviewPropertiesRetirementSeq : current.retiredSeq
    })
  } else if (current.pending) {
    // Drop the empty entry so an active hook or next visit starts a replacement read.
    hostedReviewPropertiesCache.delete(key)
    notifyHostedReviewPropertiesKey(key)
  }
}

/** Every label the review's repository or project offers; read only when the picker opens. */
export function readHostedReviewLabelCandidates(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewLabel[]> {
  return callHostedReview(
    repo,
    'hostedReview.labelCandidates',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY,
    'Editing labels requires a newer Orca server. Update the server and try again.'
  )
}

/** People (and GitHub teams, when listable) who may review; read only when the picker opens. */
export function readHostedReviewReviewerCandidates(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewReviewerCandidates> {
  return callHostedReview(
    repo,
    'hostedReview.reviewerCandidates',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY,
    'Requesting reviewers requires a newer Orca server. Update the server and try again.'
  )
}

export function markGitHubHostedReviewDraft(
  repo: Repo,
  target: Extract<HostedReviewPropertiesParams['target'], { provider: 'github' }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  return callHostedReview(
    repo,
    'github.markPRDraft',
    { repo: `id:${repo.id}`, prNumber: target.number, prRepo: target.prRepo },
    MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY,
    'Marking a pull request as draft requires a newer Orca server. Update the server and try again.'
  )
}
