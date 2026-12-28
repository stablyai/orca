// Guards bot item closes against dropping open PRs, live workers, active waits, or open child worktrees.
import { z } from 'zod'
import {
  botItemPrUrl,
  parseBotItemPrRef,
  type BotItemLinkView,
  type BotItemPullRequest
} from '#shared/bots/items/bot-items'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  botItemOpenWork,
  hasBotItemOpenWork,
  type BotItemOpenWork,
  type BotItemRegisteredWorktree
} from '#shared/bots/items/bot-item-open-work'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { HostPRCacheStore } from '../../github/pull-requests/refresh/host-pr-cache-recording'
import { noteMainRecordedPREntry } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import { BotItemError } from './bot-item-error'
import {
  disposePrRefreshPool,
  runCoalescedPrRefresh,
  type LivePrCheckResult,
  type LivePrRefresher
} from './bot-item-pr-refresh-pool'
import type { BotItemRecord } from './bot-items-schema'

export { disposePrRefreshPool, type LivePrCheckResult }

const PR_TIMEOUT_MS = 8_000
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

const isWritableCacheStore = (
  s: OptionalGitHubCacheStore | null | undefined
): s is HostPRCacheStore => Boolean(s && typeof s.setGitHubCache === 'function')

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
    const title = result.title ?? entry.data.title
    if (entry.data.state !== result.state || entry.data.title !== title) {
      nextPr[key] = { data: { ...entry.data, state: result.state, title }, fetchedAt: now }
      updatedKeys.push(key)
    }
  }
  if (updatedKeys.length > 0) {
    store.setGitHubCache({ ...cache, pr: nextPr })
    updatedKeys.forEach((key) => noteMainRecordedPREntry(store, key, now))
  }
}

/** Reads one GitHub PR's live state via `gh api` and updates matching local cache entries.
 *  Returns null on any error (including 404 on private repos) so cached open/draft PRs fail closed. */
export async function fetchLiveBotItemPrState(
  ref: string,
  cacheStore?: OptionalGitHubCacheStore | null,
  now: () => number = Date.now,
  signal?: AbortSignal
): Promise<LivePrCheckResult | null> {
  const parsed = signal?.aborted ? null : parseBotItemPrRef(ref)
  const [owner, repo] = parsed?.repo.split('/') ?? []
  if (!parsed || !owner || !repo) {
    return null
  }
  try {
    const opts = {
      host: 'github.com',
      timeout: PR_TIMEOUT_MS,
      idempotent: true,
      ...(signal ? { signal } : {})
    }
    const { stdout } = await ghExecFileAsync(
      ['api', `repos/${owner}/${repo}/pulls/${parsed.number}`],
      opts
    )
    const parsedBody = GitHubPullSchema.safeParse(JSON.parse(stdout))
    if (!parsedBody.success) {
      return null
    }
    const d = parsedBody.data
    const state =
      d.merged === true || d.merged_at
        ? 'merged'
        : d.state?.toLowerCase() === 'closed'
          ? 'closed'
          : d.draft === true
            ? 'draft'
            : 'open'
    const found: LivePrCheckResult = {
      ref,
      number: parsed.number,
      url: d.html_url || botItemPrUrl(ref) || ref,
      state,
      title: d.title || null
    }
    updateCachedPrState(cacheStore, found, now())
    return found
  } catch {
    return null
  }
}

export type RegisteredWorktreeReader = () => Promise<readonly BotItemRegisteredWorktree[]>

const isOpenPr = (pr: BotItemPullRequest | null): boolean =>
  Boolean(pr?.shown && (pr.state === 'open' || pr.state === 'draft'))

const linkPrRef = (link: BotItemLinkView): string | null =>
  link.kind === 'pr' ? link.ref : link.kind === 'dispatch' && link.pr?.shown ? link.pr.ref : null

/** Refreshes non-terminal or uncached linked PRs once (coalesced across concurrent callers),
 *  checks registered child worktrees for linked `file:` paths, and derives open work. */
export async function inspectBotItemCloseGuard(
  viewLinks: readonly BotItemLinkView[],
  refreshPr: LivePrRefresher,
  now: () => number = Date.now,
  signal?: AbortSignal,
  listRegisteredWorktrees?: RegisteredWorktreeReader,
  botBaseDir?: string
): Promise<{ freshLinks: BotItemLinkView[]; openWork: BotItemOpenWork }> {
  if (signal?.aborted) {
    return { freshLinks: [...viewLinks], openWork: botItemOpenWork(viewLinks) }
  }
  const seen = new Set<string>()
  const candidates: string[] = []
  let hasFileLink = false
  for (const link of viewLinks) {
    if (link.kind === 'file') {
      hasFileLink = true
      continue
    }
    const ref = linkPrRef(link)
    const needsCheck =
      link.kind === 'pr'
        ? !link.pr || isOpenPr(link.pr)
        : link.kind === 'dispatch' && isOpenPr(link.pr)
    if (needsCheck && ref && !seen.has(ref.toLowerCase()) && candidates.length < PR_MAX_REFRESHES) {
      seen.add(ref.toLowerCase())
      candidates.push(ref)
    }
  }
  const [refreshedEntries, registeredWorktrees] = await Promise.all([
    Promise.all(
      candidates.map(
        async (ref) =>
          [ref.toLowerCase(), await runCoalescedPrRefresh(refreshPr, ref, signal)] as const
      )
    ),
    hasFileLink && listRegisteredWorktrees ? listRegisteredWorktrees() : Promise.resolve([])
  ])
  const refreshedByRef = new Map(refreshedEntries)
  const checkedAt = now()
  const freshLinks = viewLinks.map((link): BotItemLinkView => {
    const ref = linkPrRef(link)
    const r = ref ? refreshedByRef.get(ref.toLowerCase()) : undefined
    if (!r || !ref || (link.kind !== 'pr' && link.kind !== 'dispatch')) {
      return link
    }
    const pr: BotItemPullRequest = link.pr?.shown
      ? { ...link.pr, title: r.title ?? link.pr.title ?? null, state: r.state, checkedAt }
      : {
          shown: true,
          ref,
          number: r.number,
          url: r.url,
          checks: null,
          review: null,
          title: r.title,
          state: r.state,
          checkedAt
        }
    return { ...link, pr }
  })
  return { freshLinks, openWork: botItemOpenWork(freshLinks, registeredWorktrees, botBaseDir) }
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
    ),
    ...openWork.worktrees.map((wt) => {
      const label = wt.displayName || wt.branch
      const host = wt.hostId && wt.hostId !== 'local' ? `host:${wt.hostId}` : null
      const detail = [label, host].filter(Boolean).join(' · ')
      return `- Open worktree: file:${wt.ref}${detail ? ` (${detail})` : ''} [id:${wt.worktreeId}]`
    })
  ]
  const hasWorktreeBlocker = openWork.worktrees.length > 0
  const guidance =
    to === 'done'
      ? hasWorktreeBlocker
        ? "Finish this work and remove any open linked child worktrees (a finished worker leaves its worktree registered), or pass `--force --reason '...'` if closing anyway is intentional."
        : "Wait for this work to finish, or pass `--force --reason '...'` if closing anyway is intentional (for example, a review-only audit on someone else's open PR)."
      : hasWorktreeBlocker
        ? "Finish or stop this work and remove any open linked child worktrees first, or pass `--force` with `--reason '...'` if dropping it is intentional."
        : "Finish or stop this work first, or pass `--force` with `--reason '...'` if dropping it is intentional."
  throw new BotItemError(
    'item_has_open_work',
    [`Item ${item.number} still has open work attached:`, ...blockers, guidance].join('\n'),
    { openWork }
  )
}
