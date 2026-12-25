// A linked PR's row as fresh as Orca knows it: the host's read, or this window's PR cache when that
// read it later, and merged once any source read it merged, so a PR merged since the host's read
// shows merged, not its last CI result. While the item page shows, each PR's workspace counts as a
// visible sidebar row, so the shared PR refresh queue keeps it fresh at the sidebar's cadence and
// stops when the page closes.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useGitHubLinkPeekPrState } from '@/components/native-chat/links/previews/NativeChatGitHubLinkPeek'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type {
  BotItemGitHubRow,
  BotItemLinkRow
} from '../../../../../shared/bots/items/bot-item-link-rows'
import { isOpenBotItemPrRow } from '../../../../../shared/bots/items/bot-item-link-order'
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

function readOf(cache: AppState['prCache'], row: BotItemGitHubRow): PrRead | null {
  return row.type === 'pr' ? (prReads(cache).get(row.url.toLowerCase()) ?? null) : null
}

/** The row with this window's PR cache over the host's read. */
function liveRow(row: BotItemGitHubRow, read: PrRead | null): BotItemGitHubRow {
  const newer = read !== null && (row.checkedAt === null || read.at > row.checkedAt)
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

type PrState = NonNullable<BotItemGitHubRow['state']>

/** The row with its link preview's answer: it fills an unread state, and merged beats any other. */
function previewedRow(row: BotItemGitHubRow, preview: PrState | null): BotItemGitHubRow {
  if (preview && row.state === null) {
    return { ...row, state: preview }
  }
  return preview === 'merged' ? { ...row, state: preview, checks: null } : row
}

export function useBotItemLivePr(row: BotItemGitHubRow, visible: boolean): BotItemGitHubRow {
  const read = useAppStoreKey('prCache', (prCache) => readOf(prCache, row))
  const live = liveRow(row, read)
  // A PR that may still change is read once on screen through the link card's lookup. Its answer
  // fills a state neither cache has read; merged can't change, so it also beats any other.
  const changeable = live.type === 'pr' && live.state !== 'merged'
  // A closed read isn't asked about, but a merge the lookup already knows still beats it.
  const asks = changeable && live.state !== 'closed'
  const preview = useGitHubLinkPeekPrState(changeable ? live.url : null, asks && visible)
  return previewedRow(live, preview)
}

const NONE_READ: readonly boolean[] = []

/** The rows with PRs open or draft first, so a card that shows only `shown` of them never hides an
 *  open one behind a merged one. A shown chip notes the state it displays, which its link preview can
 *  know before any cache the store holds. */
export function useBotItemOpenPrsFirst(
  rows: readonly BotItemGitHubRow[],
  shown: number
): [readonly BotItemGitHubRow[], (key: string, state: PrState) => void] {
  const [noted, setNoted] = useState<ReadonlyMap<string, PrState>>(() => new Map())
  const note = useCallback(
    (key: string, state: PrState) =>
      setNoted((before) => (before.get(key) === state ? before : new Map(before).set(key, state))),
    []
  )
  // Only a card that hides some reads the cache.
  const open = useAppStoreKey(
    'prCache',
    useShallow((prCache: AppState['prCache']) =>
      rows.length <= shown
        ? NONE_READ
        : rows.map((row) =>
            isOpenBotItemPrRow(
              previewedRow(liveRow(row, readOf(prCache, row)), noted.get(row.key) ?? null)
            )
          )
    )
  )
  const ordered = useMemo(() => {
    if (open === NONE_READ) {
      return rows
    }
    const openKeys = new Set(rows.filter((_, index) => open[index]).map((row) => row.key))
    return rows.toSorted((a, b) => Number(openKeys.has(b.key)) - Number(openKeys.has(a.key)))
  }, [rows, open])
  return [ordered, note]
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
