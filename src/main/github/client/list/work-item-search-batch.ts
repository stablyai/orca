import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { codeHostReadExecutionScope as workItemSearchScope } from '../../../source-control/code-host-read-execution-scope'

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { runCoalescedProbe, type CoalescedProbes } from '../../../git/remotes/coalesced-probe'
import { createGhRateLimitBlockedError } from '../../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'

const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z.record(z.string(), z.unknown()).nullish(),
    errors: z
      .array(
        z.object({
          message: z.string().optional(),
          path: z.array(z.union([z.string(), z.number()])).optional()
        })
      )
      .optional()
  })
)
type Envelope = z.infer<typeof envelopeSchema>
export type WorkItemSearchType = 'ISSUE' | 'ISSUE_ADVANCED'
type SearchRequest = {
  search: string
  /** Search answers a repository the account can't see with zero results; naming it rejects instead. */
  repository?: { owner: string; repo: string }
  searchType?: WorkItemSearchType
  first: number
  after?: string
  selection: string
  countSearch?: string
  options: GitHubRepoExecOptions
  environment?: NodeJS.ProcessEnv
  noCache?: boolean
  cacheResults?: boolean
}
type PendingSearch = {
  request: SearchRequest
  environment: NodeJS.ProcessEnv
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  countReaders?: PendingSearch[]
}

export const WORK_ITEM_SEARCH_CACHE_MS = 120_000
const MAX_BATCH = 10
// Leave room for Windows argv escaping and the gh executable path.
const MAX_BATCH_QUERY_CHARS = 12_000
const pending = new Map<string, PendingSearch[]>()
type SearchEnd = { at: number; count?: number }
type SearchResponse<T> = { at: number; value: T; end?: SearchEnd }
const activeReads = new Map<string, number>()
const searchEnds = new BoundedMap<string, SearchEnd>({
  maxEntries: 512,
  maxBytes: 1024 * 1024,
  sizeOf: (_, key) => Buffer.byteLength(key) + 16
})
const inFlight: CoalescedProbes<SearchResponse<unknown>> = new Map()
const countCarriers = new Map<string, { value: Promise<unknown>; noCache?: boolean }>()
const responses = new BoundedMap<string, { at: number; value: unknown }>({
  maxEntries: 512,
  maxBytes: 16 * 1024 * 1024,
  sizeOf: (value, key) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value))
})

/** A create makes every saved or running search older than GitHub. */
export function forgetWorkItemSearches(): void {
  responses.clear()
  inFlight.clear()
  countCarriers.clear()
}

let evictExpired: NodeJS.Timeout | undefined

function rememberResponse(key: string, response: SearchResponse<unknown>): void {
  if (!responses.set(key, response)) {
    return
  }
  // Every response has expired one TTL after the last write.
  if (evictExpired) {
    evictExpired.refresh()
    return
  }
  evictExpired = setTimeout(() => {
    evictExpired = undefined
    responses.clear()
    searchEnds.clear()
  }, WORK_ITEM_SEARCH_CACHE_MS)
  evictExpired.unref()
}

function responseKey(
  scope: string,
  request: Pick<SearchRequest, 'search' | 'searchType' | 'first' | 'after' | 'selection'>
): string {
  return JSON.stringify([
    scope,
    request.searchType ?? 'ISSUE',
    request.search,
    request.first,
    request.after,
    request.selection
  ])
}

function countFromResponse(value: unknown): { issueCount: number } | undefined {
  if (value && typeof value === 'object' && 'issueCount' in value) {
    const count = value.issueCount
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
      return { issueCount: count }
    }
  }
  return undefined
}

function countKey(scope: string, search: string, searchType?: WorkItemSearchType): string {
  return responseKey(scope, { search, searchType, first: 1, selection: 'issueCount' })
}

export function workItemSearchEnded(
  scope: string,
  search: string,
  searchType: WorkItemSearchType | undefined,
  offset: number
): boolean {
  const key = countKey(scope, search, searchType)
  const end = searchEnds.get(key)
  if (end?.count === undefined || offset < end.count) {
    return false
  }
  const age = Date.now() - end.at
  const count = countFromResponse(responses.peek(key)?.value)
  if (age < 0 || age >= WORK_ITEM_SEARCH_CACHE_MS || count?.issueCount !== end.count) {
    searchEnds.delete(key)
    return false
  }
  return true
}

async function readSearch(request: SearchRequest, environment: NodeJS.ProcessEnv, scope: string) {
  const key = countKey(scope, request.countSearch ?? request.search, request.searchType)
  const active = activeReads.get(key) ?? 0
  activeReads.set(key, active + 1)
  // A retry can reverse both send and reply order. Only an uncontested read can prove an end.
  const end: SearchEnd = { at: Date.now() }
  if (active === 0 && request.countSearch) {
    searchEnds.set(key, end)
  } else {
    searchEnds.delete(key)
  }
  try {
    const value = await enqueueSearch(request, environment, scope)
    return { value, end }
  } finally {
    const remaining = (activeReads.get(key) ?? 1) - 1
    if (remaining) {
      activeReads.set(key, remaining)
    } else {
      activeReads.delete(key)
    }
  }
}

function rememberCount(
  scope: string,
  request: SearchRequest,
  response: SearchResponse<unknown>
): void {
  const count = countFromResponse(response.value)
  if (!request.countSearch || !count) {
    return
  }
  const key = countKey(scope, request.countSearch, request.searchType)
  const previous = responses.get(key)
  if (!previous || previous.at <= response.at) {
    rememberResponse(key, { at: response.at, value: count })
  }
}

export function requestWorkItemSearch<T>(request: SearchRequest): Promise<SearchResponse<T>> {
  const environment = { ...(request.environment ?? request.options.env ?? process.env) }
  const scope = workItemSearchScope(request.options, environment)
  const key = responseKey(scope, request)
  const carrier = countCarriers.get(key)
  // A forced list's count is fresher than a cached one.
  const cached =
    carrier?.noCache || request.noCache || request.cacheResults === false
      ? undefined
      : responses.get(key)
  if (cached && Date.now() - cached.at < WORK_ITEM_SEARCH_CACHE_MS) {
    rememberCount(scope, request, cached)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The cache key includes the complete selection; callers validate its response shape.
    return Promise.resolve(cached as SearchResponse<T>)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Coalescing uses the complete selection key; callers validate the selected response.
  return runCoalescedProbe(inFlight, `${key}:${Boolean(request.noCache)}`, async (ownsKey) => {
    const carried = carrier && (await carrier.value.then(countFromResponse, () => undefined))
    const read = carried ? { value: carried } : await readSearch(request, environment, scope)
    const response = { at: Date.now(), value: read.value }
    if (ownsKey()) {
      if (!request.noCache && request.cacheResults !== false) {
        rememberResponse(key, response)
      }
      rememberCount(scope, request, response)
      if ('end' in read) {
        return { ...response, end: read.end }
      }
    }
    return response
  }) as Promise<SearchResponse<T>>
}

function enqueueSearch(
  request: SearchRequest,
  environment: NodeJS.ProcessEnv,
  scope: string
): Promise<unknown> {
  const value = new Promise<unknown>((resolve, reject) => {
    const batchKey = `${scope}:${Boolean(request.noCache)}`
    let queue = pending.get(batchKey)
    if (!queue) {
      queue = []
      pending.set(batchKey, queue)
      setTimeout(() => flushSearches(batchKey), 0)
    }
    queue.push({ request, environment, resolve, reject })
  })
  if (request.countSearch) {
    // Count reads join the list already selecting their count, across noCache batches.
    const carrierKey = countKey(scope, request.countSearch, request.searchType)
    const carrier = { value, noCache: request.noCache }
    countCarriers.set(carrierKey, carrier)
    const forget = (): void => {
      if (countCarriers.get(carrierKey) === carrier) {
        countCarriers.delete(carrierKey)
      }
    }
    value.then(forget, forget)
  }
  return value
}

function flushSearches(key: string): void {
  const queue = pending.get(key)
  pending.delete(key)
  if (!queue) {
    return
  }
  const countSources = new Map<string, PendingSearch>()
  for (const entry of queue) {
    if (entry.request.countSearch) {
      countSources.set(
        JSON.stringify([entry.request.searchType ?? 'ISSUE', entry.request.countSearch]),
        entry
      )
    }
  }
  const independent = queue.filter((entry) => {
    const source =
      entry.request.selection === 'issueCount' && entry.request.first === 1 && !entry.request.after
        ? countSources.get(
            JSON.stringify([entry.request.searchType ?? 'ISSUE', entry.request.search])
          )
        : undefined
    if (source) {
      ;(source.countReaders ??= []).push(entry)
      return false
    }
    return true
  })
  let batch: PendingSearch[] = []
  let characters = 0
  for (const entry of independent) {
    const size = searchSelection(entry.request, batch.length).length
    if (batch.length && (batch.length === MAX_BATCH || characters + size > MAX_BATCH_QUERY_CHARS)) {
      void executeSearches(batch)
      batch = []
      characters = 0
    }
    batch.push(entry)
    characters += size
  }
  if (batch.length) {
    void executeSearches(batch)
  }
}

function searchSelection(request: SearchRequest, index: number): string {
  const after = request.after ? `, after: ${JSON.stringify(request.after)}` : ''
  const repository = request.repository
    ? ` o${index}: repository(owner: ${JSON.stringify(request.repository.owner)}, name: ${JSON.stringify(request.repository.repo)}) { id }`
    : ''
  return `r${index}: search(type: ${request.searchType ?? 'ISSUE'}, query: ${JSON.stringify(request.search)}, first: ${request.first}${after}) { ${request.selection} }${repository}`
}

async function executeSearches(batch: PendingSearch[]): Promise<void> {
  const { options } = batch[0].request
  try {
    const guard = repositoryRateLimitGuard(options, 'graphql', options)
    if (guard.blocked) {
      throw createGhRateLimitBlockedError('graphql', guard.resetAt * 1000)
    }
    const selections = batch.map(({ request }, index) => searchSelection(request, index))
    const query = `query { ${selections.join('\n')} rateLimit { cost } }`
    // One response cache owns age; a gh cache hit would otherwise renew an older response.
    const args = ['api', 'graphql', '-F', 'query=@-']
    let envelope: Envelope
    try {
      const { stdout } = await ghExecFileAsync(args, {
        ...options,
        env: batch[0].environment,
        stdin: query,
        idempotent: true
      })
      envelope = envelopeSchema.parse(JSON.parse(stdout))
    } catch (error) {
      const { stdout } = extractExecError(error)
      if (!stdout) {
        throw error
      }
      try {
        envelope = envelopeSchema.parse(JSON.parse(stdout))
      } catch {
        throw error
      }
      if (!envelope.data || !envelope.errors?.length) {
        throw error
      }
    }
    const rateLimit = envelope.data?.rateLimit
    const cost =
      rateLimit && typeof rateLimit === 'object' && 'cost' in rateLimit ? rateLimit.cost : undefined
    noteRepositoryRateLimitSpend(
      options,
      'graphql',
      typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : batch.length,
      options
    )
    for (const [index, entry] of batch.entries()) {
      const alias = `r${index}`
      const errors = envelope.errors?.filter(
        (error) => !error.path?.length || error.path[0] === alias
      )
      const value = envelope.data?.[alias]
      const count = countFromResponse(value)
      for (const reader of entry.countReaders ?? []) {
        if (
          count &&
          !errors?.some(({ path }) => !path || path.length < 2 || path[1] === 'issueCount')
        ) {
          reader.resolve(count)
        } else {
          reader.reject(new Error('GitHub search response missing count'))
        }
      }
      const failures = [
        ...(errors ?? []),
        ...(envelope.errors?.filter(({ path }) => path?.[0] === `o${index}`) ?? [])
      ]
      if (failures.length || value === undefined || value === null) {
        entry.reject(
          new Error(
            failures.map((error) => error.message).join('; ') ||
              'GitHub search response missing data'
          )
        )
      } else {
        entry.resolve(value)
      }
    }
  } catch (error) {
    for (const entry of batch) {
      entry.reject(error)
      for (const reader of entry.countReaders ?? []) {
        reader.reject(error)
      }
    }
  }
}
