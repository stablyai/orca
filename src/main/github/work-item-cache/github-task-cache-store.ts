import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { GITHUB_TASK_CACHE_STATES } from '#shared/github/work-items/github-task-cache-types'
import { buildGitHubTaskCacheKey, type GitHubTaskCacheKeyParts } from './github-task-cache-scope'
import {
  deduplicateAndCapIssues,
  GITHUB_TASK_CACHE_SCHEMA_VERSION,
  persistedCacheSchema,
  type GitHubTaskCacheEntry
} from './github-task-cache-schema'

type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

const DEFAULT_GITHUB_TASK_CACHE_TTL_MS = 15 * 60_000
const DEFAULT_GITHUB_TASK_CACHE_SWR_MS = 60 * 60_000
export const DEFAULT_MAX_ISSUES_PER_ENTRY = 500
const DEFAULT_MAX_CACHE_ENTRIES = 200
const DEFAULT_MAX_TOTAL_ISSUES = 10_000

type InvalidationWatermark = {
  seq: number
  at: number
}

type GitHubTaskCacheLookup =
  | { status: 'fresh'; entry: GitHubTaskCacheEntry }
  | { status: 'stale'; entry: GitHubTaskCacheEntry }
  | { status: 'miss'; reason: 'absent' | 'expired' | 'bypass' }

type GitHubTaskCacheStoreOptions = {
  filePath: string
  ttlMs?: number
  staleWhileRevalidateMs?: number
  maxEntries?: number
  maxIssuesPerEntry?: number
  maxTotalIssues?: number
  now?: () => number
}

export class GitHubTaskCacheStore {
  private readonly filePath: string
  private readonly ttlMs: number
  private readonly staleWhileRevalidateMs: number
  private readonly maxEntries: number
  private readonly maxIssuesPerEntry: number
  private readonly maxTotalIssues: number
  private readonly now: () => number
  private readonly entries = new Map<string, GitHubTaskCacheEntry>()
  private readonly keyInvalidations = new Map<string, InvalidationWatermark>()
  private readonly repoInvalidations = new Map<string, InvalidationWatermark>()
  private mutationSeq = 0
  private loadPromise: Promise<void> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(options: GitHubTaskCacheStoreOptions) {
    this.filePath = options.filePath
    this.ttlMs = options.ttlMs ?? DEFAULT_GITHUB_TASK_CACHE_TTL_MS
    this.staleWhileRevalidateMs = options.staleWhileRevalidateMs ?? DEFAULT_GITHUB_TASK_CACHE_SWR_MS
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES
    this.maxIssuesPerEntry = options.maxIssuesPerEntry ?? DEFAULT_MAX_ISSUES_PER_ENTRY
    this.maxTotalIssues = options.maxTotalIssues ?? DEFAULT_MAX_TOTAL_ISSUES
    this.now = options.now ?? (() => Date.now())
  }

  nowMs(): number {
    return this.now()
  }

  currentMutationSeq(): number {
    return this.mutationSeq
  }

  private ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadFromDisk()
    return this.loadPromise
  }

  private mergeDiskWatermarks(
    target: Map<string, InvalidationWatermark>,
    persisted: Record<string, number> | undefined
  ): void {
    if (!persisted) {
      return
    }
    for (const [key, at] of Object.entries(persisted)) {
      const existing = target.get(key)
      target.set(key, {
        seq: existing?.seq ?? 0,
        at: existing ? Math.max(existing.at, at) : at
      })
    }
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = persistedCacheSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) {
        this.entries.clear()
        return
      }
      this.entries.clear()
      this.mergeDiskWatermarks(this.keyInvalidations, parsed.data.invalidatedAt)
      this.mergeDiskWatermarks(this.repoInvalidations, parsed.data.invalidatedRepos)
      for (const [key, entry] of Object.entries(parsed.data.entries)) {
        if (this.isRejectedByAnyWatermark(key, entry.repoKey, entry.fetchedAt, undefined)) {
          continue
        }
        this.entries.set(key, {
          accountScope: entry.accountScope,
          repoKey: entry.repoKey,
          state: entry.state,
          fetchedAt: entry.fetchedAt,
          complete: entry.complete,
          items: entry.items.slice(0, this.maxIssuesPerEntry)
        })
      }
      this.pruneInvalidations()
      this.evictOverCaps(null)
    } catch (error) {
      this.entries.clear()
      if (!isDefinitiveAbsence(error)) {
        console.warn('[github-task-cache] Ignoring unreadable or corrupt cache file:', error)
      }
    }
  }

  private isRejectedByWatermark(
    watermark: InvalidationWatermark | undefined,
    fetchedAt: number,
    startSeq: number | undefined
  ): boolean {
    if (!watermark) {
      return false
    }
    if (startSeq !== undefined && watermark.seq > 0) {
      if (startSeq < watermark.seq) {
        return true
      }
      return fetchedAt < watermark.at
    }
    return fetchedAt <= watermark.at
  }

  private isRejectedByAnyWatermark(
    key: string,
    repoKey: string,
    fetchedAt: number,
    startSeq: number | undefined
  ): boolean {
    return (
      this.isRejectedByWatermark(this.keyInvalidations.get(key), fetchedAt, startSeq) ||
      this.isRejectedByWatermark(this.repoInvalidations.get(repoKey), fetchedAt, startSeq)
    )
  }

  private classifyEntry(entry: GitHubTaskCacheEntry, allowStale: boolean): GitHubTaskCacheLookup {
    const age = this.now() - entry.fetchedAt
    if (age >= 0 && age < this.ttlMs) {
      return { status: 'fresh', entry }
    }
    if (allowStale && age >= this.ttlMs && age < this.ttlMs + this.staleWhileRevalidateMs) {
      return { status: 'stale', entry }
    }
    return { status: 'miss', reason: 'expired' }
  }

  async hasEntriesForRepo(ownerRepo: GitHubTaskCacheKeyParts['ownerRepo']): Promise<boolean> {
    await this.ensureLoaded()
    const repoKey = githubRepoIdentityKey(ownerRepo)
    for (const entry of this.entries.values()) {
      if (entry.repoKey === repoKey) {
        return true
      }
    }
    return false
  }

  async read(
    parts: GitHubTaskCacheKeyParts,
    options: { forceRefresh?: boolean; allowStale?: boolean } = {}
  ): Promise<GitHubTaskCacheLookup> {
    await this.ensureLoaded()
    if (options.forceRefresh) {
      return { status: 'miss', reason: 'bypass' }
    }
    const allowStale = options.allowStale === true
    const direct = this.entries.get(buildGitHubTaskCacheKey(parts))
    const directResult = direct ? this.classifyEntry(direct, allowStale) : null
    if (directResult && directResult.status === 'fresh') {
      return directResult
    }
    // A complete state=all snapshot can also satisfy open/closed queries cleanly.
    if (parts.state !== 'all') {
      const combined = this.entries.get(
        buildGitHubTaskCacheKey({
          accountScope: parts.accountScope,
          ownerRepo: parts.ownerRepo,
          state: 'all'
        })
      )
      if (combined?.complete) {
        const combinedResult = this.classifyEntry(combined, allowStale)
        if (combinedResult.status === 'fresh') {
          return combinedResult
        }
        if (combinedResult.status === 'stale' && !directResult) {
          return combinedResult
        }
      }
    }
    return directResult ?? { status: 'miss', reason: 'absent' }
  }

  async write(
    parts: GitHubTaskCacheKeyParts,
    items: readonly MainWorkItem[],
    options: {
      complete?: boolean
      fetchedAt?: number
      startSeq?: number
      persistImmediately?: boolean
    } = {}
  ): Promise<GitHubTaskCacheEntry | null> {
    await this.ensureLoaded()
    const key = buildGitHubTaskCacheKey(parts)
    const repoKey = githubRepoIdentityKey(parts.ownerRepo)
    const fetchedAt = options.fetchedAt ?? this.now()
    if (this.isRejectedByAnyWatermark(key, repoKey, fetchedAt, options.startSeq)) {
      return null
    }
    const existing = this.entries.get(key)
    // Never let an older out-of-order write overwrite a fresher snapshot.
    if (existing && existing.fetchedAt > fetchedAt) {
      return existing
    }

    // Never carry forward existing.complete onto a partial write, which would hide gaps created outside Orca.
    const nextItems = deduplicateAndCapIssues(items, repoKey, this.maxIssuesPerEntry)
    const entry: GitHubTaskCacheEntry = {
      accountScope: parts.accountScope,
      repoKey,
      state: parts.state,
      fetchedAt,
      complete: options.complete === true,
      items: nextItems
    }
    this.entries.set(key, entry)
    this.evictOverCaps(key)

    const persisted = this.enqueuePersist()
    if (options.persistImmediately) {
      await persisted
    }
    return entry
  }

  /** Record a synchronous invalidation watermark immediately before any async scope resolution. */
  markRepoInvalidated(ownerRepo: GitHubTaskCacheKeyParts['ownerRepo']): void {
    const repoKey = githubRepoIdentityKey(ownerRepo)
    this.mutationSeq += 1
    const at = this.now()
    const prev = this.repoInvalidations.get(repoKey)
    this.repoInvalidations.set(repoKey, {
      seq: this.mutationSeq,
      at: prev ? Math.max(prev.at, at) : at
    })
  }

  async invalidateRepo(
    accountScope: string,
    ownerRepo: GitHubTaskCacheKeyParts['ownerRepo']
  ): Promise<void> {
    this.mutationSeq += 1
    const seq = this.mutationSeq
    const at = this.now()
    const keys = GITHUB_TASK_CACHE_STATES.map((state) =>
      buildGitHubTaskCacheKey({ accountScope, ownerRepo, state })
    )
    for (const key of keys) {
      const prev = this.keyInvalidations.get(key)
      this.keyInvalidations.set(key, {
        seq: Math.max(prev?.seq ?? 0, seq),
        at: prev ? Math.max(prev.at, at) : at
      })
    }
    await this.ensureLoaded()
    for (const key of keys) {
      this.entries.delete(key)
    }
    this.pruneInvalidations()
    await this.enqueuePersist()
  }

  async invalidateAllScopesForRepo(ownerRepo: GitHubTaskCacheKeyParts['ownerRepo']): Promise<void> {
    this.markRepoInvalidated(ownerRepo)
    await this.ensureLoaded()
    const repoKey = githubRepoIdentityKey(ownerRepo)
    for (const [key, entry] of this.entries.entries()) {
      if (entry.repoKey === repoKey) {
        this.entries.delete(key)
      }
    }
    this.pruneInvalidations()
    await this.enqueuePersist()
  }

  flush(): Promise<void> {
    return this.writeChain
  }

  private pruneWatermarkMap(map: Map<string, InvalidationWatermark>, maxSize: number): void {
    const cutoff = this.now() - (this.ttlMs + this.staleWhileRevalidateMs)
    for (const [key, watermark] of map.entries()) {
      if (watermark.at < cutoff) {
        map.delete(key)
      }
    }
    if (map.size <= maxSize) {
      return
    }
    const oldest = [...map.entries()].sort(([, left], [, right]) => left.at - right.at)
    for (const [key] of oldest) {
      if (map.size <= maxSize) {
        break
      }
      map.delete(key)
    }
  }

  private pruneInvalidations(): void {
    this.pruneWatermarkMap(this.keyInvalidations, this.maxEntries * 3)
    this.pruneWatermarkMap(this.repoInvalidations, this.maxEntries)
  }

  private evictOverCaps(pinnedKey: string | null): void {
    const totalIssues = () => {
      let sum = 0
      for (const entry of this.entries.values()) {
        sum += entry.items.length
      }
      return sum
    }
    if (this.entries.size <= this.maxEntries && totalIssues() <= this.maxTotalIssues) {
      return
    }
    const candidates = [...this.entries.entries()]
      .filter(([key]) => key !== pinnedKey)
      .sort(([, left], [, right]) => left.fetchedAt - right.fetchedAt)
    for (const [key] of candidates) {
      if (this.entries.size <= this.maxEntries && totalIssues() <= this.maxTotalIssues) {
        break
      }
      this.entries.delete(key)
    }
  }

  private enqueuePersist(): Promise<void> {
    const invalidatedAt = Object.fromEntries(
      [...this.keyInvalidations.entries()].map(([key, watermark]) => [key, watermark.at])
    )
    const invalidatedRepos = Object.fromEntries(
      [...this.repoInvalidations.entries()].map(([key, watermark]) => [key, watermark.at])
    )
    const snapshot = JSON.stringify({
      version: GITHUB_TASK_CACHE_SCHEMA_VERSION,
      entries: Object.fromEntries(this.entries.entries()),
      ...(Object.keys(invalidatedAt).length > 0 ? { invalidatedAt } : {}),
      ...(Object.keys(invalidatedRepos).length > 0 ? { invalidatedRepos } : {})
    })
    const next = this.writeChain.then(() => this.writeAtomic(snapshot))
    this.writeChain = next.catch(() => {})
    return next
  }

  private async writeAtomic(serialized: string): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tempPath, serialized, { flag: 'wx', mode: 0o600 })
      await rename(tempPath, this.filePath)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }
  }
}

let defaultStore: { filePath: string; store: GitHubTaskCacheStore } | null = null
let testStoreOverride: GitHubTaskCacheStore | null = null

export function getDefaultGitHubTaskCacheStore(): GitHubTaskCacheStore | null {
  if (testStoreOverride) {
    return testStoreOverride
  }
  if (!hasAppEnvironment()) {
    return null
  }
  const filePath = join(
    getAppEnvironment().getPath('userData'),
    'cache',
    'github-tasks-cache-v1.json'
  )
  if (!defaultStore || defaultStore.filePath !== filePath) {
    defaultStore = { filePath, store: new GitHubTaskCacheStore({ filePath }) }
  }
  return defaultStore.store
}

export function _setGitHubTaskCacheStoreForTests(store: GitHubTaskCacheStore | null): void {
  testStoreOverride = store
}
