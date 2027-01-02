// A bot's items as the panel's Items tab shows them: every open one, closed ones a page at a time, read
// again with the route's other reads (botsChanged, reconnect, foreground). A failed re-read keeps the
// last good read up. A group can request only its rooms’ items. The last read lives in the page's query
// cache (and the phone's store), so a reopen or relaunch shows it at once while it is read again.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { hashKey, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BotItemsListReadSchema,
  type BotItemsListRead
} from '../../../../src/shared/bots/items/bot-item-schema'
import { parseBotItemEventId, type BotItem } from '../../../../src/shared/bots/items/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostQueryKey, type HostQueryKey } from '../../query/host-query-key'
import type { PersistedHostFamily } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  botItemAskCardDraftsClock,
  nextBotItemListReadSeq,
  retireClosedBotItemAskCardDrafts
} from './bot-item-ask-card-drafts'
import { useHeldBotItemMoves } from './bot-item-held-moves'
import { readBotItems } from './bot-item-operations'
import { useHeldItemCloses, withHeldClose } from './needs-you-held-answers'
import { retireClosedPhoneBotItemHeldAnswers } from './use-phone-bot-item-question-steps'

export type PhoneBotItems = {
  /** The last good read, with any Closed pages read past it; null until one lands. It may be an earlier
   *  open's (or launch's) until `landed`. */
  read: BotItemsListRead | null
  /** A read landed since the list was last shown. */
  landed: boolean
  /** The host moved the seen mark here: the kept read takes it, later marks only, so the next open
   *  doesn't dot rows already seen. */
  noteSeen: (seenEventId: string) => void
  /** Closed items read past the first page. */
  items: BotItem[]
  /** Null while the latest read landed; why it failed otherwise (empty when nothing said why), with
   *  `read` the last good one, or null if none landed. */
  error: string | null
  retry: () => void
  /** The notice generation of the last successful read, null while stale or retrying. */
  currentReads: number | null
  /** Reads the next Closed page, and says what it held and whether more follow; null when there is none. */
  loadMoreClosed: (() => Promise<{ items: BotItem[]; more: boolean }>) | null
  /** The host has no Closed page past the ones read; false while they are read again. */
  closedEnded: boolean
}

const botItemsFamily: PersistedHostFamily<BotItemsListRead> = {
  family: 'bots.items',
  persist: {
    version: 1,
    dataSchema: BotItemsListReadSchema,
    // A host before `summary` answers whole; rows show none of these and the item page reads its own.
    strip: (read) => ({
      ...read,
      items: read.items.map((item) => ({
        ...item,
        description: null,
        doneMeans: null,
        closeNote: null
      }))
    })
  }
}

// Kept fresh by the route's item notices (`itemReads`), which re-read on reconnect themselves.
const ITEMS_META = { streamBacked: true, persist: botItemsFamily.persist }

/** The cache key of a bot's list on one execution host (`hostBotsKey`), for these chats or all. */
export function botItemsQueryKey(
  hostKey: string,
  botId: string,
  chatIds: readonly string[] | null
) {
  const [pairedHostId, exec] = hostKey.split('\n')
  return hostQueryKey(
    pairedHostId,
    botItemsFamily.family,
    { exec: normalizeExecutionHostId(exec) ?? LOCAL_EXECUTION_HOST_ID },
    { bot: botId, chats: chatIds?.join('\n') ?? null }
  )
}

/** Whether `next` is a later seen mark than `current`. */
function laterMark(next: string, current: string): boolean {
  return (parseBotItemEventId(next) ?? 0) > (parseBotItemEventId(current) ?? 0)
}

const NO_ITEMS: BotItem[] = []

type Status = {
  key: string
  error: string | null
  reads: number
  attempt: number
  client: RpcClient
}
type Pages = {
  key: string
  /** The rows of the list read these pages continue: a seen-only update keeps them, a new read does not. */
  baseItems: readonly BotItem[]
  depth: number
  items: BotItem[]
  cursor: string | null
}

export function usePhoneBotItems({
  client,
  hostKey,
  botId,
  chatIds,
  allPeople = false,
  showing,
  reads
}: {
  client: RpcClient | null
  /** The phone's key for the bot's host (`hostBotsKey`): a read's closed items drop their kept
   *  answer cards. */
  hostKey: string
  botId: string
  /** These chats' items (the filter); null for all. */
  chatIds: readonly string[] | null
  /** True only when the host lists every person's items (owner, not shareViewer). */
  allPeople?: boolean
  showing: boolean
  /** The route's item read count (`itemReads`): each items or workers notice, reconnect or foreground. */
  reads: number
}): PhoneBotItems {
  const queryClient = useQueryClient()
  const queryKey = useMemo(
    () => botItemsQueryKey(hostKey, botId, chatIds),
    [hostKey, botId, chatIds]
  )
  const key = hashKey(queryKey)
  const cached = useQuery<BotItemsListRead, Error, BotItemsListRead, HostQueryKey>({
    queryKey,
    queryFn: skipToken,
    meta: ITEMS_META,
    // Each landed read is a new list, as before, so its deeper Closed pages are read again with it.
    structuralSharing: false,
    notifyOnChangeProps: ['data']
  }).data
  const [status, setStatus] = useState<Status | null>(null)
  // The key whose read landed while shown; hidden, the next showing waits for its own.
  const [landedKey, setLandedKey] = useState<string | null>(null)
  if (!showing && landedKey !== null) {
    setLandedKey(null)
  }
  const [failedFirst, setFailedFirst] = useState<{ key: string; error: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [pages, setPages] = useState<Pages | null>(null)
  const generation = useRef(0)

  useEffect(() => {
    if (!showing || !client || client.getState() !== 'connected') {
      return
    }
    let current = true
    const askedAt = botItemAskCardDraftsClock()
    const readSeq = nextBotItemListReadSeq()
    void readBotItems(client, botId, { chatIds }).then((answer) => {
      if (answer.kind === 'read') {
        const counts = chatIds === null && allPeople ? answer.value.counts : undefined
        retireClosedBotItemAskCardDrafts(
          hostKey,
          botId,
          answer.value.items,
          askedAt,
          counts,
          readSeq
        )
        retireClosedPhoneBotItemHeldAnswers(
          hostKey,
          botId,
          answer.value.items,
          askedAt,
          counts,
          readSeq
        )
      }
      if (!current) {
        return
      }
      if (answer.kind === 'read') {
        queryClient.setQueryData(queryKey, answer.value)
        setStatus({ key, error: null, reads, attempt, client })
        setFailedFirst(null)
        setLandedKey(key)
      } else {
        const error = answer.message ?? ''
        setStatus((last) => (last?.key === key ? { ...last, error } : null))
        setFailedFirst({ key, error })
      }
    })
    return () => {
      current = false
    }
  }, [
    client,
    hostKey,
    botId,
    chatIds,
    allPeople,
    key,
    queryClient,
    queryKey,
    showing,
    reads,
    attempt
  ])

  const read = cached ?? null
  const noteSeen = useCallback(
    (seenEventId: string) =>
      queryClient.setQueryData<BotItemsListRead>(queryKey, (last) =>
        last && laterMark(seenEventId, last.seenEventId) ? { ...last, seenEventId } : last
      ),
    [queryClient, queryKey]
  )
  const ownPages = pages?.key === key ? pages : null
  const depth = ownPages?.depth ?? 0
  const upToDate = ownPages !== null && ownPages.baseItems === read?.items
  // A newer list moves where its first page ends, so the loaded depth is read again from the new end:
  // no closed item is stranded between a stale page and a spent cursor (as the desktop does).
  useEffect(() => {
    if (!client || !read || depth === 0 || upToDate) {
      return
    }
    const mine = ++generation.current
    void readClosedPages(
      client,
      hostKey,
      botId,
      chatIds,
      read.nextClosedCursor ?? null,
      depth
    ).then((next) => {
      if (generation.current === mine) {
        setPages(next ? { key, baseItems: read.items, depth, ...next } : null)
      }
    })
  }, [client, read, depth, upToDate, hostKey, botId, chatIds, key])

  const cursor = upToDate ? ownPages.cursor : depth === 0 ? (read?.nextClosedCursor ?? null) : null
  const loadMoreClosed = useCallback(async () => {
    if (!client || !read || !cursor) {
      return { items: [], more: false }
    }
    const mine = ++generation.current
    const next = await readClosedPages(client, hostKey, botId, chatIds, cursor, 1)
    if (!next) {
      throw new Error('read_failed')
    }
    if (generation.current === mine) {
      setPages((prev) => {
        const kept = prev?.key === key && prev.baseItems === read.items ? prev : null
        return {
          key,
          baseItems: read.items,
          depth: (kept?.depth ?? 0) + 1,
          items: [...(kept?.items ?? []), ...next.items],
          cursor: next.cursor
        }
      })
    }
    return { items: next.items, more: next.cursor !== null }
  }, [client, read, cursor, hostKey, botId, chatIds, key])

  const closes = useHeldItemCloses(hostKey)
  const moves = useHeldBotItemMoves(hostKey)
  const pageItems = ownPages?.items
  const { shownRead, closedPages } = useMemo(() => {
    const pages = pageItems ?? NO_ITEMS
    if (!read || (closes.size === 0 && !moves.held)) {
      return { shownRead: read, closedPages: pages }
    }
    const counts = { ...read.counts }
    const draw = (item: BotItem) => {
      const shown = moves.draw(withHeldClose(item, closes))
      if (shown.status !== item.status) {
        counts[item.status] = Math.max(0, (counts[item.status] ?? 0) - 1)
        counts[shown.status] = (counts[shown.status] ?? 0) + 1
      }
      return shown
    }
    return {
      shownRead: { ...read, items: read.items.map(draw), counts },
      closedPages: pages.map(draw)
    }
  }, [read, pageItems, closes, moves])
  return {
    read: shownRead,
    landed: landedKey === key,
    noteSeen,
    // While the depth is read again, the old rows stay up.
    items: closedPages,
    error: status?.key === key ? status.error : failedFirst?.key === key ? failedFirst.error : null,
    retry: () => setAttempt((value) => value + 1),
    currentReads:
      status?.key === key &&
      status.client === client &&
      status.error === null &&
      status.attempt === attempt
        ? status.reads
        : null,
    loadMoreClosed: cursor ? loadMoreClosed : null,
    closedEnded: read !== null && cursor === null && (depth === 0 || upToDate)
  }
}

/** Up to `depth` Closed pages from `cursor`, each dropping its items' kept answer cards; null if a
 *  read fails. */
async function readClosedPages(
  client: RpcClient,
  hostKey: string,
  botId: string,
  chatIds: readonly string[] | null,
  cursor: string | null,
  depth: number
): Promise<{ items: BotItem[]; cursor: string | null } | null> {
  const items: BotItem[] = []
  let next = cursor
  for (let page = 0; page < depth && next; page++) {
    const askedAt = botItemAskCardDraftsClock()
    const readSeq = nextBotItemListReadSeq()
    const answer = await readBotItems(client, botId, {
      closedCursor: next,
      closedOnly: true,
      chatIds
    })
    if (answer.kind !== 'read') {
      return null
    }
    retireClosedBotItemAskCardDrafts(
      hostKey,
      botId,
      answer.value.items,
      askedAt,
      undefined,
      readSeq
    )
    retireClosedPhoneBotItemHeldAnswers(
      hostKey,
      botId,
      answer.value.items,
      askedAt,
      undefined,
      readSeq
    )
    items.push(
      ...answer.value.items.filter((item) => item.status === 'done' || item.status === 'canceled')
    )
    next = answer.value.nextClosedCursor ?? null
  }
  return { items, cursor: next }
}
