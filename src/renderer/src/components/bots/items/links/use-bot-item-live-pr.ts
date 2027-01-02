// A linked PR's row as fresh as Orca knows it: the host's read, or this window's PR cache when that
// read it later, and merged once any source read it merged, so a PR merged since the host's read
// shows merged, not its last CI result. While the item page shows, each PR's workspace counts as a
// visible sidebar row, so the shared PR refresh queue keeps it fresh at the sidebar's cadence and
// stops when the page closes.
import { useEffect, useMemo } from 'react'
import { useGitHubLinkPeekPrState } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import {
  useGitHubLinkPeekPrReads,
  type GitHubLinkPeekPrRead
} from '@/components/native-chat/links/previews/use-github-link-peek-pr-reads'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { BotItemGitHubRow, BotItemLinkRow } from '#shared/bots/items/bot-item-link-rows'
import { appStoreActions } from '@/store/actions'

type PrRead = {
  title: string | null
  state: NonNullable<BotItemGitHubRow['state']>
  checks: string | null
  at: number
}
type PrCacheEntry = NonNullable<AppState['prCache'][string]>

// Each cache the store holds, its newest read per lower-cased PR URL: built once per cache, shared
// by every PR row, so a store write elsewhere costs a row one lookup, not a scan of the cache.
const readsByCache = new WeakMap<AppState['prCache'], ReadonlyMap<string, PrRead>>()
// One read per cache entry, so a write to another PR hands a row the same object and skips its render.
const readsByEntry = new WeakMap<PrCacheEntry, PrRead>()

function entryRead(entry: PrCacheEntry, data: NonNullable<PrCacheEntry['data']>): PrRead {
  let read = readsByEntry.get(entry)
  if (!read) {
    read = {
      title: data.title || null,
      state: data.state,
      checks: data.checksStatus ?? null,
      at: entry.fetchedAt
    }
    readsByEntry.set(entry, read)
  }
  return read
}

function prReads(cache: AppState['prCache']): ReadonlyMap<string, PrRead> {
  let reads = readsByCache.get(cache)
  if (!reads) {
    const byUrl = new Map<string, PrRead>()
    for (const entry of Object.values(cache)) {
      const data = entry?.data
      if (!data?.url) {
        continue
      }
      const url = data.url.toLowerCase()
      const known = byUrl.get(url)
      // Merged wins over a newer read of the same PR under another key.
      if (
        !known ||
        (known.state !== 'merged' && (data.state === 'merged' || entry.fetchedAt > known.at))
      ) {
        byUrl.set(url, entryRead(entry, data))
      }
    }
    reads = byUrl
    readsByCache.set(cache, reads)
  }
  return reads
}

/** The host's row, or this window's read of the PR unless that is older: a check run again changes the
 *  window's read without a new time. */
function newestPrRow(row: BotItemGitHubRow, read: PrRead | null): BotItemGitHubRow {
  const newer = read !== null && (row.checkedAt === null || read.at >= row.checkedAt)
  const fresh = newer
    ? {
        ...row,
        title: read.title ?? row.title,
        state: read.state,
        checks: read.checks,
        checkedAt: read.at
      }
    : row
  // Merged can't change: a merged read from any source beats open or draft, whatever the clocks.
  const merged = fresh.state !== 'merged' && (row.state === 'merged' || read?.state === 'merged')
  return merged ? { ...fresh, state: 'merged' as const, checks: null } : fresh
}

/** The row, or the link card's read of the PR where that is newer. The card reads no checks. */
function peekedPrRow(
  row: BotItemGitHubRow,
  peek: GitHubLinkPeekPrRead | undefined
): BotItemGitHubRow {
  if (!peek || row.state === 'merged' || row.state === peek.state) {
    return row
  }
  return peek.state === 'merged' || row.checkedAt === null || peek.at > row.checkedAt
    ? { ...row, state: peek.state, checks: null, checkedAt: peek.at }
    : row
}

/** These PR rows as fresh as this window has them, asking for nothing. */
export function useBotItemNewestPrs(rows: readonly BotItemGitHubRow[]): BotItemGitHubRow[] {
  const reads = useAppStoreKey(
    'prCache',
    useShallow((prCache: AppState['prCache']) =>
      rows.map((row) => prReads(prCache).get(row.url.toLowerCase()) ?? null)
    )
  )
  const peeks = useGitHubLinkPeekPrReads(useMemo(() => rows.map((row) => row.url), [rows]))
  return useMemo(
    () =>
      rows.map((row, index) => peekedPrRow(newestPrRow(row, reads[index] ?? null), peeks[index])),
    [rows, reads, peeks]
  )
}

export function useBotItemLivePr(row: BotItemGitHubRow, visible: boolean): BotItemGitHubRow {
  const read = useAppStoreKey('prCache', (prCache) =>
    row.type === 'pr' ? (prReads(prCache).get(row.url.toLowerCase()) ?? null) : null
  )
  const live = newestPrRow(row, read)
  // A PR that may still change is read once on screen through the link card's lookup. Its answer
  // fills a state neither cache has read; merged can't change, so it also beats open or draft.
  const asks = live.type === 'pr' && live.state !== 'merged' && live.state !== 'closed'
  const state = useGitHubLinkPeekPrState(asks ? live.url : null, asks && visible)
  if (state && live.state === null) {
    return { ...live, state }
  }
  return state === 'merged' ? { ...live, state, checks: null } : live
}

/** Reports the workspaces behind the page's PR rows as visible while it is mounted. */
export function useBotItemPrWorkspacesVisible(rows: readonly BotItemLinkRow[]): void {
  const publish = appStoreActions.setVisibleItemPageReviewWorktreeIds
  const key = useMemo(
    () =>
      [
        ...new Set(
          rows.flatMap((row) =>
            row.kind === 'github' && row.type === 'pr' && row.worktreeId ? [row.worktreeId] : []
          )
        )
      ].join('\n'),
    [rows]
  )
  useEffect(() => {
    publish(key ? key.split('\n') : [])
  }, [key, publish])
  useEffect(() => () => publish([]), [publish])
}
