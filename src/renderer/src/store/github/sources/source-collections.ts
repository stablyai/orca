import type { Repo } from '#shared/repository/repo-types'
import type { ListWorkItemsResult } from '#shared/github/work-items/work-item-types'
import { isWorkItemPageIncomplete } from '#shared/github/work-items/work-item-page-errors'
import type { WorkItemsCacheSources } from '../cache/cache-model'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { bindingKey } from '../task-records/task-record-model'
import { nextProviderRequestId } from '../requests/request-coordination'
import { withBoundedCacheEntry, evictStaleEntries } from '../cache/cache-policy'
import { foldReportedCandidates } from './source-candidate-evidence'
import { workItemsCacheKey } from '../cache/cache-identity'
import { taskPageGitHubResumeCache } from '@/store/github/sources/task-page-github-resume-cache'
import {
  GitHubSourceOwnership,
  githubCollectionScope,
  type Attempt,
  type CollectionOwner
} from './source-preference-ownership'

type Evidence = {
  attempt: Attempt
  sources: WorkItemsCacheSources
  empty: boolean
  fetchedAt: number
}
type CountAnswer = { totalCount: number; totalPages: number }
type CountRecord = {
  answer: CountAnswer
  scopes: string[]
  counts: number[]
  query: string
  limit: number
  fetchedAt: number
  owners: CollectionOwner[]
}
type CountFact = Pick<CountRecord, 'answer' | 'counts' | 'query' | 'limit'>

const isSameRepository = (
  a: WorkItemsCacheSources['issues'] | undefined,
  b: WorkItemsCacheSources['issues'] | undefined
): boolean => a === b || (!!a && !!b && githubRepoIdentityKey(a) === githubRepoIdentityKey(b))

const readsSameRepositories = (a: WorkItemsCacheSources, b: WorkItemsCacheSources): boolean =>
  isSameRepository(a.issues, b.issues) && isSameRepository(a.prs, b.prs)

/** Whether the answer came from the repositories this row's source preference asks for. */
function followsSourcePreference(
  { binding, repo }: Attempt,
  envelope: ListWorkItemsResult<unknown>
): boolean {
  const sources = envelope.sources
  const preference = repo?.issueSourcePreference
  const origin = sources.originCandidate
  const upstream = sources.upstreamCandidate
  // Why: older hosts omit the raw candidates. Absent is unavailable evidence, never a contradiction (present null is
  // unresolved): the collection is admitted under the effective issue/PR sources it reports, and only the candidates
  // it does report are checked against, or recorded over, the owner's.
  const unavailable = origin === undefined || upstream === undefined
  if (unavailable || !binding || !preference || preference === 'auto') {
    return true
  }
  if (preference === 'origin') {
    return isSameRepository(origin, sources.issues) && isSameRepository(origin, sources.prs)
  }
  const issues = upstream ?? (envelope.issueSourceFellBack ? origin : null)
  return (
    isSameRepository(issues, sources.issues) && isSameRepository(upstream ?? origin, sources.prs)
  )
}

/** Collection membership and discovery reuse task bindings; accepted records own only task facts. */
export class GitHubSourceCollections extends GitHubSourceOwnership {
  private evidence: Record<string, Evidence> = {}
  private counts = new Map<string, CountRecord>()
  private listeners = new Set<() => void>()
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private notify() {
    for (const listener of this.listeners) {
      listener()
    }
  }
  protected reuse(repo: Repo, preference: Repo['issueSourcePreference']) {
    const oldBinding = githubTaskBinding(repo),
      nextBinding = githubTaskBinding({ ...repo, issueSourcePreference: preference })
    if (oldBinding === nextBinding) {
      return
    }
    const matches = (sources: WorkItemsCacheSources) => {
      const target =
        preference === 'origin'
          ? sources.originCandidate
          : (sources.upstreamCandidate ?? sources.originCandidate)
      return (
        target &&
        sources.issues &&
        sources.prs &&
        githubRepoIdentityKey(target) === githubRepoIdentityKey(sources.issues) &&
        githubRepoIdentityKey(target) === githubRepoIdentityKey(sources.prs)
      )
    }
    this.store.setState((state) => {
      const additions: typeof state.workItemsCache = {}
      for (const entry of Object.values(state.workItemsCache)) {
        const context = entry.collection
        if (
          !context ||
          context.owner !== this.context(repo) ||
          entry.error ||
          entry.issueSourceFellBack ||
          !entry.sources ||
          !matches(entry.sources)
        ) {
          continue
        }
        const key = workItemsCacheKey(
          repo.id,
          context.limit,
          context.query,
          context.cacheScope,
          nextBinding
        )
        additions[key] = { ...entry, sourceBinding: nextBinding }
      }
      return Object.keys(additions).length
        ? { workItemsCache: evictStaleEntries({ ...state.workItemsCache, ...additions }) }
        : state
    })
    const scopes = new Map<string, string>()
    for (const evidence of Object.values(this.evidence)) {
      if (
        evidence.attempt.repo &&
        evidence.attempt.owner === this.owners.get(bindingKey(repo)) &&
        !scopes.has(evidence.attempt.scope) &&
        matches(evidence.sources)
      ) {
        scopes.set(
          evidence.attempt.scope,
          githubCollectionScope(
            { ...repo, issueSourcePreference: preference },
            evidence.attempt.source
          )
        )
      }
    }
    if (scopes.size === 0) {
      return
    }
    // Collected first so the one pass never visits the aliases it adds.
    const aliases = new Map<string, CountRecord>()
    for (const value of this.counts.values()) {
      if (value.scopes.some((scope) => scopes.has(scope))) {
        const next = value.scopes.map((scope) => scopes.get(scope) ?? scope)
        aliases.set(this.countKey(next, value.query, value.limit), { ...value, scopes: next })
      }
    }
    for (const [key, value] of aliases) {
      this.counts.set(key, value)
    }
    this.boundCounts()
  }

  private evidenceKey(attempt: Attempt, query: string) {
    return JSON.stringify([attempt.scope, query.trim()])
  }
  private retire(scope: string, query?: string, keepZero = false) {
    for (const [key, value] of this.counts) {
      const index = value.scopes.indexOf(scope)
      const hit = index !== -1 && !(keepZero && value.counts[index] === 0)
      if (hit && (query === undefined || value.query === query)) {
        this.counts.delete(key)
      }
    }
    this.notify()
  }
  /** Takes the answer's candidates into its owner. False when a newer answer already decided otherwise. */
  private updateOwner(
    owner: CollectionOwner,
    attempt: Attempt,
    sources: WorkItemsCacheSources,
    followsPreference: boolean
  ): boolean {
    const previous = owner.candidates
    const candidates = foldReportedCandidates(previous?.sources, sources)
    const contradictsEvidence = Object.values(this.evidence).some(
      (known) =>
        known.attempt.scope === attempt.scope && !readsSameRepositories(known.sources, sources)
    )
    const contradictsOwner =
      !followsPreference || (previous && candidates.contradicted) || contradictsEvidence
    if (attempt.order < owner.order && contradictsOwner) {
      return false
    }
    owner.order = Math.max(owner.order, attempt.order)
    if (contradictsOwner) {
      this.retireOwners([owner])
    }
    if (!previous || !structuralValuesEqual(previous.sources, candidates.sources)) {
      owner.candidates = { data: null, sources: candidates.sources, fetchedAt: Date.now() }
      this.notify()
    }
    return true
  }
  private rejectCollection(attempt: Attempt, query: string) {
    delete this.evidence[this.evidenceKey(attempt, query)]
    this.retire(attempt.scope)
    const episode = attempt.write ?? attempt.binding?.incarnation
    if (attempt.repo && episode) {
      void this.recover(attempt.repo, episode)
    }
  }
  private recordFirstPage(
    attempt: Attempt,
    { sources, errors, items }: ListWorkItemsResult<unknown>,
    query: string
  ) {
    const key = this.evidenceKey(attempt, query)
    if (isWorkItemPageIncomplete(errors)) {
      delete this.evidence[key]
      return
    }
    const empty = items.length === 0
    this.evidence = withBoundedCacheEntry(this.evidence, key, {
      attempt,
      sources,
      empty,
      fetchedAt: Date.now()
    })
    if (empty) {
      // An empty page contradicts only a count that saw rows for this scope; zero-count repos keep the shared pages.
      this.retire(attempt.scope, query.trim(), true)
    }
  }
  /** Whether a listed page may be shown, judged by the repositories it came from. */
  accept(
    attempt: Attempt,
    envelope: ListWorkItemsResult<unknown>,
    query: string,
    firstPage: boolean
  ) {
    if (!this.current(attempt)) {
      return false
    }
    const owner = attempt.binding && attempt.owner
    const followsPreference = followsSourcePreference(attempt, envelope)
    if (
      attempt.repo &&
      owner &&
      !this.updateOwner(owner, attempt, envelope.sources, followsPreference)
    ) {
      return false
    }
    if (!followsPreference) {
      this.rejectCollection(attempt, query)
      return false
    }
    if (firstPage && owner) {
      this.recordFirstPage(attempt, envelope, query)
    }
    return true
  }
  verified(attempt: Attempt, query: string) {
    const evidence = this.evidence[this.evidenceKey(attempt, query)]
    return evidence &&
      evidence.attempt.binding?.incarnation === attempt.binding?.incarnation &&
      evidence.attempt.write === attempt.write
      ? evidence
      : undefined
  }
  candidate(repo: Repo) {
    return this.owners.get(bindingKey(repo))?.candidates
  }
  /** A status write moves only its hosts' fences, so only these rows' owners are re-captured. */
  syncHostRepos(repos: readonly Repo[]) {
    const owned = new Map<string, CollectionOwner>()
    for (const repo of repos) {
      const owner = this.owners.get(bindingKey(repo))
      if (owner) {
        owned.set(bindingKey(repo), owner)
      }
    }
    this.sync(repos, owned)
  }
  countKey(scopes: readonly string[], query: string, limit: number) {
    return JSON.stringify([[...scopes].sort(), query.trim(), limit])
  }
  count(key: string) {
    const value = this.counts.get(key)
    if (value) {
      value.fetchedAt = Date.now()
    }
    return value?.answer
  }
  answer(key: string, attempts: Attempt[], fact: CountFact) {
    this.counts.set(key, {
      ...fact,
      query: fact.query.trim(),
      scopes: attempts.map((a) => a.scope),
      fetchedAt: Date.now(),
      owners: attempts.flatMap((a) => (a.owner ? [a.owner] : []))
    })
    this.boundCounts()
    this.notify()
    return fact.answer
  }
  private boundCounts() {
    this.counts = new Map(Object.entries(evictStaleEntries(Object.fromEntries(this.counts))))
  }
  /** Each owner's lifetime ends on its own; the shared cache is rebuilt and published once per batch. */
  protected retireOwners(owners: readonly CollectionOwner[]) {
    const retired = new Set(owners)
    for (const [key, evidence] of Object.entries(this.evidence)) {
      if (evidence.attempt.owner && retired.has(evidence.attempt.owner)) {
        delete this.evidence[key]
      }
    }
    for (const [key, count] of this.counts) {
      if (count.owners.some((owner) => retired.has(owner))) {
        this.counts.delete(key)
      }
    }
    const oldIds = new Set(owners.map((owner) => owner.id))
    for (const owner of owners) {
      taskPageGitHubResumeCache.retireOwner(owner.id)
      owner.id = nextProviderRequestId()
    }
    this.store.setState((state) => {
      const kept = Object.entries(state.workItemsCache).filter(
        ([, entry]) => !entry.collection || !oldIds.has(entry.collection.owner)
      )
      return {
        workItemsCache:
          kept.length === Object.keys(state.workItemsCache).length
            ? state.workItemsCache
            : Object.fromEntries(kept),
        workItemsInvalidationNonce: state.workItemsInvalidationNonce + 1
      }
    })
    this.notify()
  }
}
