// Guards bot item closes against dropping open PRs, live workers, or active waits.
import { z } from 'zod'
import {
  botItemPrUrl,
  parseBotItemPrRef,
  type BotItemLinkView,
  type BotItemPullRequest
} from '../../shared/bots/bot-items'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  botItemOpenWork,
  hasBotItemOpenWork,
  type BotItemOpenWork
} from '../../shared/bots/bot-item-open-work'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import type { HostPRCacheStore } from '../github/pull-requests/refresh/host-pr-cache-recording'
import { noteMainRecordedPREntry } from '../github/pull-requests/refresh/main-recorded-pr-entries'
import { BotItemError } from './bot-item-error'
import type { BotItemRecord } from './bot-items-schema'

const PR_TIMEOUT_MS = 8_000
const PR_CONCURRENCY = 3
const PR_MAX_REFRESHES = 10

const GitHubPullSchema = lazyZodSchema(() =>
  z.object({
    merged: z.boolean().nullish(),
    merged_at: z.string().nullish(),
    state: z.string().nullish(),
    draft: z.boolean().nullish(),
    html_url: z.string().nullish(),
    title: z.string().nullish()
  })
)

export type OptionalGitHubCacheStore = Pick<HostPRCacheStore, 'getGitHubCache'> &
  Partial<Pick<HostPRCacheStore, 'setGitHubCache'>>
export type LivePrCheckResult = {
  ref: string
  number: number
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  title: string | null
}
export type LivePrRefresher = (ref: string) => Promise<LivePrCheckResult | null>

type RefreshPool = {
  inFlight: Map<string, Promise<LivePrCheckResult | null>>
  active: number
  queue: (() => void)[]
}
const refreshPools = new WeakMap<LivePrRefresher, RefreshPool>()

function runCoalescedPrRefresh(
  refreshPr: LivePrRefresher,
  ref: string
): Promise<LivePrCheckResult | null> {
  let pool = refreshPools.get(refreshPr)
  if (!pool) {
    pool = { inFlight: new Map(), active: 0, queue: [] }
    refreshPools.set(refreshPr, pool)
  }
  const key = ref.toLowerCase()
  const existing = pool.inFlight.get(key)
  if (existing) {
    return existing
  }
  const promise = (async () => {
    if (pool.active >= PR_CONCURRENCY) {
      await new Promise<void>((resolve) => pool.queue.push(resolve))
    } else {
      pool.active += 1
    }
    try {
      return await refreshPr(ref)
    } catch {
      return null
    } finally {
      const next = pool.queue.shift()
      if (next) {
        next()
      } else {
        pool.active -= 1
      }
    }
  })().finally(() => {
    pool.inFlight.delete(key)
  })
  pool.inFlight.set(key, promise)
  return promise
}

function isWritableCacheStore(
  store: OptionalGitHubCacheStore | null | undefined
): store is HostPRCacheStore {
  return Boolean(store && typeof store.setGitHubCache === 'function')
}

function updateCachedPrState(
  store: OptionalGitHubCacheStore | null | undefined,
  result: LivePrCheckResult,
  now: number
): void {
  if (!isWritableCacheStore(store)) {
    return
  }
  const cache = store.getGitHubCache()
  const targetUrl = result.url.toLowerCase()
  const updatedKeys: string[] = []
  const nextPr = { ...cache.pr }
  for (const [key, entry] of Object.entries(cache.pr)) {
    if (!entry?.data || entry.data.url.toLowerCase() !== targetUrl) {
      continue
    }
    const nextTitle = result.title ?? entry.data.title
    if (entry.data.state !== result.state || entry.data.title !== nextTitle) {
      nextPr[key] = {
        data: { ...entry.data, state: result.state, title: nextTitle },
        fetchedAt: now
      }
      updatedKeys.push(key)
    }
  }
  if (updatedKeys.length > 0) {
    store.setGitHubCache({ ...cache, pr: nextPr })
    for (const key of updatedKeys) {
      noteMainRecordedPREntry(store, key, now)
    }
  }
}

/** Reads one GitHub PR's live state via `gh api` and updates matching local cache entries.
 *  Returns null on any error (including 404 on private repos) so cached open/draft PRs fail closed. */
export async function fetchLiveBotItemPrState(
  ref: string,
  cacheStore?: OptionalGitHubCacheStore | null,
  now: () => number = Date.now
): Promise<LivePrCheckResult | null> {
  const parsed = parseBotItemPrRef(ref)
  const [owner, repo] = parsed?.repo.split('/') ?? []
  if (!parsed || !owner || !repo) {
    return null
  }
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', `repos/${owner}/${repo}/pulls/${parsed.number}`],
      { host: 'github.com', timeout: PR_TIMEOUT_MS, idempotent: true }
    )
    const parsedBody = GitHubPullSchema.safeParse(JSON.parse(stdout))
    if (!parsedBody.success) {
      return null
    }
    const data = parsedBody.data
    const merged =
      data.merged === true || (typeof data.merged_at === 'string' && data.merged_at.length > 0)
    const closed = typeof data.state === 'string' && data.state.toLowerCase() === 'closed'
    const state = merged ? 'merged' : closed ? 'closed' : data.draft === true ? 'draft' : 'open'
    const url = data.html_url || botItemPrUrl(ref) || ref
    const title = data.title || null
    const found: LivePrCheckResult = { ref, number: parsed.number, url, state, title }
    updateCachedPrState(cacheStore, found, now())
    return found
  } catch {
    return null
  }
}

function applyRefreshedPr(
  pr: BotItemPullRequest | null,
  ref: string,
  r: LivePrCheckResult | null,
  now: number
): BotItemPullRequest | null {
  if (!r) {
    return pr
  }
  const base = pr?.shown
    ? { ...pr, title: r.title ?? pr.title ?? null }
    : {
        shown: true as const,
        ref,
        number: r.number,
        url: r.url,
        checks: null,
        review: null,
        title: r.title
      }
  return { ...base, state: r.state, checkedAt: now }
}

const isOpenPr = (pr: BotItemPullRequest | null): boolean =>
  Boolean(pr?.shown && (pr.state === 'open' || pr.state === 'draft'))

/** Refreshes non-terminal or uncached linked PRs once (coalesced across concurrent callers), then derives open work. */
export async function inspectBotItemCloseGuard(
  viewLinks: readonly BotItemLinkView[],
  refreshPr: LivePrRefresher,
  now: () => number = Date.now
): Promise<{ freshLinks: BotItemLinkView[]; openWork: BotItemOpenWork }> {
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const link of viewLinks) {
    const ref =
      link.kind === 'pr' && (!link.pr || isOpenPr(link.pr))
        ? link.ref
        : link.kind === 'dispatch' && link.pr?.shown && isOpenPr(link.pr)
          ? link.pr.ref
          : null
    if (ref && !seen.has(ref.toLowerCase()) && candidates.length < PR_MAX_REFRESHES) {
      seen.add(ref.toLowerCase())
      candidates.push(ref)
    }
  }
  const refreshedByRef = new Map<string, LivePrCheckResult | null>()
  await Promise.all(
    candidates.map(async (ref) => {
      refreshedByRef.set(ref.toLowerCase(), await runCoalescedPrRefresh(refreshPr, ref))
    })
  )
  const checkedAt = now()
  const freshLinks = viewLinks.map((link): BotItemLinkView => {
    const prRef =
      link.kind === 'pr'
        ? link.ref
        : link.kind === 'dispatch' && link.pr?.shown
          ? link.pr.ref
          : null
    const refreshed = prRef ? refreshedByRef.get(prRef.toLowerCase()) : undefined
    if (refreshed === undefined || !prRef || (link.kind !== 'pr' && link.kind !== 'dispatch')) {
      return link
    }
    return { ...link, pr: applyRefreshedPr(link.pr, prRef, refreshed, checkedAt) }
  })
  return { freshLinks, openWork: botItemOpenWork(freshLinks) }
}

export function assertBotItemCloseAllowed(
  item: Pick<BotItemRecord, 'number'>,
  to: 'done' | 'canceled',
  openWork: BotItemOpenWork
): void {
  if (!hasBotItemOpenWork(openWork)) {
    return
  }
  const blockers = [
    ...openWork.pullRequests.map((pr) => `- Open PR: ${pr.ref} (${pr.state}) ${pr.url}`),
    ...openWork.workers.map(
      (w) =>
        `- Live worker: dispatch:${w.latest ?? w.ref} (${w.title ? `${w.title} · ${w.state}` : w.state})`
    ),
    ...openWork.automations.map(
      (a) => `- Active wait: automation:${a.ref}${a.name ? ` (${a.name})` : ''}`
    )
  ]
  const guidance =
    to === 'done'
      ? 'Wait for this work to finish, or pass `--force --reason "..."` if closing anyway is intentional (for example, a review-only audit on someone else\'s open PR).'
      : 'Finish or stop this work first, or pass `--force` with `--reason "..."` if dropping it is intentional.'
  throw new BotItemError(
    'item_has_open_work',
    [`Item ${item.number} still has open work attached:`, ...blockers, guidance].join('\n'),
    { openWork }
  )
}
