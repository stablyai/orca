// Guards bot item closes against dropping open PRs, live workers, or active waits.
// Refreshes non-terminal or uncached linked PRs once before blocking and updates stale local cache entries.
import {
  botItemPrUrl,
  parseBotItemPrRef,
  type BotItemLinkView,
  type BotItemPullRequest
} from '../../shared/bots/bot-items'
import {
  botItemOpenWork,
  hasBotItemOpenWork,
  type BotItemOpenWork
} from '../../shared/bots/bot-item-open-work'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { classifyGhError } from '../github/api/gh-error-classification'
import type { HostPRCacheStore } from '../github/pull-requests/refresh/host-pr-cache-recording'
import { noteMainRecordedPREntry } from '../github/pull-requests/refresh/main-recorded-pr-entries'
import { BotItemError } from './bot-item-error'
import { linkWords } from './bot-items-input'
import type { BotItemLinkRecord, BotItemRecord } from './bot-items-schema'

const PR_TIMEOUT_MS = 8_000
const PR_CONCURRENCY = 3
const PR_MAX_REFRESHES = 10

export type OptionalGitHubCacheStore = Pick<HostPRCacheStore, 'getGitHubCache'> &
  Partial<Pick<HostPRCacheStore, 'setGitHubCache'>>
export type LivePrCheckResult =
  | {
      kind: 'found'
      ref: string
      number: number
      url: string
      state: 'open' | 'draft' | 'merged' | 'closed'
      title: string | null
    }
  | { kind: 'not_found'; ref: string }
export type LivePrRefresher = (ref: string) => Promise<LivePrCheckResult | null>

export function assertBotItemCloseForceArgs(args: {
  to: 'done' | 'canceled'
  note?: string
  reason?: string
  force?: boolean
}): void {
  const { to, note, reason, force } = args
  if (to === 'canceled' && !reason?.trim()) {
    throw new BotItemError('invalid_argument', 'Canceling needs a reason: --reason "..."')
  }
  if (to === 'done' && reason !== undefined && !force) {
    throw new BotItemError('invalid_argument', '--reason goes with --force; otherwise use --note.')
  }
  if (to === 'done' && force && !reason?.trim() && !note?.trim()) {
    throw new BotItemError(
      'invalid_argument',
      'Closing with --force needs a reason: --force --reason "..."'
    )
  }
}

export function resolveBotItemCloseFields(args: {
  to: 'done' | 'canceled'
  note?: string
  reason?: string
  force?: boolean
}): { closeNote: string | null; forceReason?: string } {
  const { to, note, reason, force } = args
  const closeNote =
    to === 'canceled' ? (reason ?? note ?? null) : ((note?.trim() ? note : reason) ?? null)
  const forceReason =
    to === 'done' && force && reason?.trim() && note?.trim() && reason.trim() !== note.trim()
      ? reason
      : undefined
  return { closeNote, ...(forceReason ? { forceReason } : {}) }
}

/** Refuses a guarded close if a brand-new link arrived while the host checked PR/worker state. */
export function assertCheckedLinksUnchanged(
  item: BotItemRecord,
  currentLinks: readonly BotItemLinkRecord[],
  checkedLinks: readonly string[] | undefined
): void {
  if (!checkedLinks) {
    return
  }
  const seen = new Set(checkedLinks)
  if (currentLinks.some((link) => !seen.has(linkWords(link)))) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} gained new links while checking open work. Run the command again.`
    )
  }
}

function updateCachedPrState(
  store: OptionalGitHubCacheStore | null | undefined,
  result: Extract<LivePrCheckResult, { kind: 'found' }>,
  now: number
): void {
  if (!store || typeof store.setGitHubCache !== 'function') {
    return
  }
  const writable = store as HostPRCacheStore
  const cache = writable.getGitHubCache()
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
    writable.setGitHubCache({ ...cache, pr: nextPr })
    for (const key of updatedKeys) {
      noteMainRecordedPREntry(writable, key, now)
    }
  }
}

/** Reads one GitHub PR's live state via `gh api` and updates any matching local cache entry. */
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
    const raw: unknown = JSON.parse(stdout)
    if (typeof raw !== 'object' || raw === null) {
      return null
    }
    const r = raw as Record<string, unknown>
    const merged = r.merged === true || (typeof r.merged_at === 'string' && r.merged_at.length > 0)
    const closed = typeof r.state === 'string' && r.state.toLowerCase() === 'closed'
    const state = merged ? 'merged' : closed ? 'closed' : r.draft === true ? 'draft' : 'open'
    const url =
      typeof r.html_url === 'string' && r.html_url ? r.html_url : (botItemPrUrl(ref) ?? ref)
    const title = typeof r.title === 'string' && r.title ? r.title : null
    const found: Extract<LivePrCheckResult, { kind: 'found' }> = {
      kind: 'found',
      ref,
      number: parsed.number,
      url,
      state,
      title
    }
    updateCachedPrState(cacheStore, found, now())
    return found
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return classifyGhError(msg).type === 'not_found' ? { kind: 'not_found', ref } : null
  }
}

function applyRefreshedPr(
  pr: BotItemPullRequest | null,
  ref: string,
  refreshed: LivePrCheckResult | null,
  now: number
): BotItemPullRequest | null {
  if (!refreshed) {
    return pr
  }
  if (refreshed.kind === 'not_found') {
    return null
  }
  return pr?.shown
    ? { ...pr, state: refreshed.state, title: refreshed.title ?? pr.title ?? null, checkedAt: now }
    : {
        shown: true,
        ref,
        number: refreshed.number,
        url: refreshed.url,
        state: refreshed.state,
        checks: null,
        review: null,
        title: refreshed.title,
        checkedAt: now
      }
}

const isOpenPr = (pr: BotItemPullRequest | null): boolean =>
  Boolean(pr?.shown && (pr.state === 'open' || pr.state === 'draft'))

/** Refreshes non-terminal or uncached linked PRs once, then derives live open work. */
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
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(PR_CONCURRENCY, candidates.length) }, async () => {
      while (next < candidates.length) {
        const ref = candidates[next++]!
        refreshedByRef.set(ref.toLowerCase(), await refreshPr(ref).catch(() => null))
      }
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
