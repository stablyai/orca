import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import {
  GITHUB_ISSUE_STATE_REASONS,
  type GitHubWorkItem
} from '#shared/github/work-items/work-item-types'
import {
  GITHUB_TASK_CACHE_STATES,
  type GitHubTaskCacheState
} from '#shared/github/work-items/github-task-cache-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sortWorkItemsByNumber } from '#shared/work-items/work-item-order'
import { buildGitHubTaskCacheKey, type GitHubTaskCacheKeyParts } from './github-task-cache-scope'

type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

const GITHUB_TASK_CACHE_SCHEMA_VERSION = 1
const DEFAULT_GITHUB_TASK_CACHE_TTL_MS = 15 * 60_000
const DEFAULT_GITHUB_TASK_CACHE_SWR_MS = 60 * 60_000
export const DEFAULT_MAX_ISSUES_PER_ENTRY = 500
const DEFAULT_MAX_CACHE_ENTRIES = 200
const DEFAULT_MAX_TOTAL_ISSUES = 10_000

const MAX_TITLE_CHARS = 512
const MAX_URL_CHARS = 1024
const MAX_LABELS = 50
const MAX_ASSIGNEES = 20

const cachedAssigneeSchema = lazyZodSchema(() =>
  z.object({
    login: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string()
  })
)

const cachedIssueSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    type: z.literal('issue'),
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['open', 'closed']),
    stateReason: z.enum(GITHUB_ISSUE_STATE_REASONS).nullable().optional(),
    url: z.string(),
    labels: z.array(z.string()),
    labelColors: z.record(z.string(), z.string()).optional(),
    updatedAt: z.string(),
    createdAt: z.string().optional(),
    author: z.string().nullable(),
    authorAvatarUrl: z.string().optional(),
    commentCount: z.number().int().nonnegative().optional(),
    openBlockerCount: z.number().int().positive().optional(),
    assignees: z.array(cachedAssigneeSchema).optional(),
    apiHost: z.string().optional(),
    repo: z.string()
  })
)

const cachedEntrySchema = lazyZodSchema(() =>
  z.object({
    accountScope: z.string(),
    repoKey: z.string(),
    state: z.enum(GITHUB_TASK_CACHE_STATES),
    fetchedAt: z.number().finite(),
    complete: z.boolean(),
    items: z.array(cachedIssueSchema)
  })
)

const persistedCacheSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(GITHUB_TASK_CACHE_SCHEMA_VERSION),
    entries: z.record(z.string(), cachedEntrySchema)
  })
)

type CachedGitHubTaskIssue = z.infer<typeof cachedIssueSchema>

type GitHubTaskCacheEntry = {
  accountScope: string
  repoKey: string
  state: GitHubTaskCacheState
  fetchedAt: number
  complete: boolean
  items: CachedGitHubTaskIssue[]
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

function sanitizeCachedIssue(item: MainWorkItem, repoKey: string): CachedGitHubTaskIssue | null {
  if (item.type !== 'issue' || !Number.isSafeInteger(item.number) || item.number <= 0) {
    return null
  }
  const labels = item.labels.slice(0, MAX_LABELS)
  const labelColors = item.labelColors
    ? Object.fromEntries(
        labels
          .map((label) => [label, item.labelColors?.[label]])
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      )
    : undefined
  const assignees = item.assignees?.slice(0, MAX_ASSIGNEES).map((assignee) => ({
    login: assignee.login,
    name: assignee.name ?? null,
    avatarUrl: assignee.avatarUrl ?? ''
  }))
  const stateReason =
    item.stateReason === null
      ? null
      : GITHUB_ISSUE_STATE_REASONS.find((reason) => reason === item.stateReason)
  return {
    id: item.id,
    type: 'issue',
    number: item.number,
    title: item.title.slice(0, MAX_TITLE_CHARS),
    state: item.state === 'closed' ? 'closed' : 'open',
    ...(stateReason !== undefined ? { stateReason } : {}),
    url: item.url.slice(0, MAX_URL_CHARS),
    labels,
    ...(labelColors && Object.keys(labelColors).length > 0 ? { labelColors } : {}),
    updatedAt: item.updatedAt,
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    author: item.author ?? null,
    ...(item.authorAvatarUrl ? { authorAvatarUrl: item.authorAvatarUrl } : {}),
    ...(typeof item.commentCount === 'number' && item.commentCount >= 0
      ? { commentCount: Math.floor(item.commentCount) }
      : {}),
    ...(typeof item.openBlockerCount === 'number' && item.openBlockerCount > 0
      ? { openBlockerCount: Math.floor(item.openBlockerCount) }
      : {}),
    ...(assignees ? { assignees } : {}),
    ...(item.apiHost ? { apiHost: item.apiHost } : {}),
    repo: repoKey
  }
}

export function toMainWorkItem(cached: CachedGitHubTaskIssue): MainWorkItem {
  const item: Omit<GitHubWorkItem, 'repoId'> = {
    id: cached.id,
    type: 'issue',
    number: cached.number,
    title: cached.title,
    state: cached.state,
    ...(cached.stateReason !== undefined ? { stateReason: cached.stateReason } : {}),
    url: cached.url,
    labels: [...cached.labels],
    ...(cached.labelColors ? { labelColors: { ...cached.labelColors } } : {}),
    updatedAt: cached.updatedAt,
    ...(cached.createdAt ? { createdAt: cached.createdAt } : {}),
    author: cached.author,
    ...(cached.authorAvatarUrl ? { authorAvatarUrl: cached.authorAvatarUrl } : {}),
    ...(cached.commentCount !== undefined ? { commentCount: cached.commentCount } : {}),
    ...(cached.openBlockerCount !== undefined ? { openBlockerCount: cached.openBlockerCount } : {}),
    ...(cached.assignees
      ? { assignees: cached.assignees.map((assignee) => ({ ...assignee })) }
      : {}),
    ...(cached.apiHost ? { apiHost: cached.apiHost } : {})
  }
  return item
}

function deduplicateAndCapIssues(
  items: readonly MainWorkItem[],
  repoKey: string,
  maxIssuesPerEntry: number
): CachedGitHubTaskIssue[] {
  const byNumber = new Map<number, CachedGitHubTaskIssue>()
  for (const item of items) {
    const sanitized = sanitizeCachedIssue(item, repoKey)
    if (sanitized) {
      byNumber.set(sanitized.number, sanitized)
    }
  }
  return sortWorkItemsByNumber([...byNumber.values()]).slice(0, maxIssuesPerEntry)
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

  private ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadFromDisk()
    return this.loadPromise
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
      for (const [key, entry] of Object.entries(parsed.data.entries)) {
        this.entries.set(key, {
          accountScope: entry.accountScope,
          repoKey: entry.repoKey,
          state: entry.state,
          fetchedAt: entry.fetchedAt,
          complete: entry.complete,
          items: entry.items.slice(0, this.maxIssuesPerEntry)
        })
      }
      this.evictOverCaps(null)
    } catch (error) {
      this.entries.clear()
      if (!isDefinitiveAbsence(error)) {
        console.warn('[github-task-cache] Ignoring unreadable or corrupt cache file:', error)
      }
    }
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
    options: { complete?: boolean; fetchedAt?: number; persistImmediately?: boolean } = {}
  ): Promise<GitHubTaskCacheEntry> {
    await this.ensureLoaded()
    const key = buildGitHubTaskCacheKey(parts)
    const repoKey = githubRepoIdentityKey(parts.ownerRepo)
    const fetchedAt = options.fetchedAt ?? this.now()
    const complete = options.complete === true
    const existing = this.entries.get(key)
    // Never let an older out-of-order write overwrite a fresher snapshot.
    if (existing && existing.fetchedAt > fetchedAt) {
      return existing
    }

    let nextItems = deduplicateAndCapIssues(items, repoKey, this.maxIssuesPerEntry)
    let nextComplete = complete
    // Never downgrade an existing fresh complete snapshot with a smaller partial page.
    if (
      existing &&
      existing.complete &&
      !complete &&
      this.classifyEntry(existing, false).status === 'fresh'
    ) {
      nextItems = deduplicateAndCapIssues(
        [...existing.items.map(toMainWorkItem), ...items],
        repoKey,
        this.maxIssuesPerEntry
      )
      nextComplete = true
    }

    const entry: GitHubTaskCacheEntry = {
      accountScope: parts.accountScope,
      repoKey,
      state: parts.state,
      fetchedAt,
      complete: nextComplete,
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

  async invalidateRepo(
    accountScope: string,
    ownerRepo: GitHubTaskCacheKeyParts['ownerRepo']
  ): Promise<void> {
    await this.ensureLoaded()
    let removed = false
    for (const state of GITHUB_TASK_CACHE_STATES) {
      if (this.entries.delete(buildGitHubTaskCacheKey({ accountScope, ownerRepo, state }))) {
        removed = true
      }
    }
    if (removed) {
      await this.enqueuePersist()
    }
  }

  flush(): Promise<void> {
    return this.writeChain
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
    const snapshot = JSON.stringify({
      version: GITHUB_TASK_CACHE_SCHEMA_VERSION,
      entries: Object.fromEntries(this.entries.entries())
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
