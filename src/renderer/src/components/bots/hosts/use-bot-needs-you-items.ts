// Activity inbox's per-bot Needs you items read: one shared read per bot between ActivityInbox and the rail's
// mark pruner, calling `bots.items.owner.list` with `needsYouOnly: true` and `summary: true` so the host skips
// non-needs-you open items, Closed pages, counts, item links, worker joins and `.git/HEAD` reads.
import { useCallback, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotChangeKind, BotChangeScope } from '#shared/bots/core/bot-change-scope'
import { BOT_ITEM_LIMITS, type BotItem } from '#shared/bots/items/bot-items'
import { botGroupItemInGroup } from '#shared/bots/groups/bot-group-items-scope'
import { mergeNamedBotItems } from '#shared/bots/items/bot-item-merge'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { botItemsNoticeParts } from '#shared/bots/items/bot-items-notice-parts'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import {
  createBotHostRead,
  watchBotHostRead,
  useBotHostRead,
  type BotHostRead,
  type BotHostReadState
} from '@/components/bots/hosts/use-bot-host-read'
import {
  useBotHostReadPending,
  useBotHostReadState
} from '@/components/bots/hosts/use-bot-host-read-state'
import { KEPT_COMPACT_ITEM_LISTS } from '@/components/bots/items/list/bot-items-kept-cache'

export type BotNeedsYouItemsRead = BotItemsListRead

const ITEMS_MIN_READ_GAP_MS = 500
// Inbox rows show Needs you items only, never worker badges, so worker notices do not trigger re-reads.
const NEEDS_YOU_ITEMS_KINDS: readonly BotChangeKind[] = ['items']

function needsYouNoticeParts(
  scope: BotChangeScope | undefined,
  botId: string
): readonly string[] | null {
  if (!scope?.kinds?.length) {
    return null
  }
  const kinds = scope.kinds.filter((kind) => kind !== 'workers')
  return kinds.length === 0 ? [] : botItemsNoticeParts({ ...scope, kinds }, botId)
}

/** Keeps only Needs you items and drops Closed pagination, so older hosts that ignore `needsYouOnly` stay safe. */
function normalizeNeedsYouRead(
  read: BotNeedsYouItemsRead,
  chats?: ReadonlySet<string>
): BotNeedsYouItemsRead {
  const items = read.items.filter(
    (item) => item.status === 'needs_you' && (!chats || botGroupItemInGroup(item, chats))
  )
  return {
    items,
    counts: {},
    seenEventId: read.seenEventId
  }
}

async function loadNeedsYouItems(
  bot: BotRef,
  previous: BotNeedsYouItemsRead | null,
  ask: { whole: boolean; parts: readonly string[] },
  chats?: ReadonlySet<string>
): Promise<BotNeedsYouItemsRead> {
  const query = {
    botId: bot.id,
    summary: true,
    needsYouOnly: true
  }
  if (
    !ask.whole &&
    previous &&
    ask.parts.length > 0 &&
    ask.parts.length <= BOT_ITEM_LIMITS.listPage
  ) {
    const asked = new Set(ask.parts)
    const answer = await callBotRpc(bot, 'bots.items.owner.list', {
      ...query,
      uids: [...ask.parts]
    })
    // A host before `uids` answers whole: normalize directly without a second RPC.
    if (answer.nextClosedCursor || answer.items.some((item) => !asked.has(item.uid))) {
      return reuseEqualJson(previous, normalizeNeedsYouRead(answer, chats))
    }
    return mergeNamedBotItems(previous, normalizeNeedsYouRead(answer, chats), ask.parts)
  }
  const answer = await callBotRpc(bot, 'bots.items.owner.list', {
    ...query,
    ...(chats && chats.size <= BOT_ITEM_LIMITS.listChatsMax ? { chatIds: [...chats] } : {})
  })
  return reuseEqualJson(previous, normalizeNeedsYouRead(answer, chats))
}

export function createNeedsYouItemsRead(
  scope?: (bot: BotRef) => ReadonlySet<string> | undefined
): BotHostRead<BotNeedsYouItemsRead> {
  return createBotHostRead(
    'bots.items.owner.list',
    (result: BotNeedsYouItemsRead) => normalizeNeedsYouRead(result),
    'Failed to read bot needs-you items:',
    NEEDS_YOU_ITEMS_KINDS,
    ITEMS_MIN_READ_GAP_MS,
    scope ? false : KEPT_COMPACT_ITEM_LISTS,
    {
      partsOf: (scope, botId) => needsYouNoticeParts(scope, botId),
      maxParts: BOT_ITEM_LIMITS.listPage,
      load: (bot, previous, ask) => loadNeedsYouItems(bot, previous, ask, scope?.(bot))
    }
  )
}

const needsYouItemsRead = createNeedsYouItemsRead()

export function useBotNeedsYouItems(
  bot: Bot | null,
  /** See `useBotHostRead`. */
  rereadHeld = true
): {
  read: BotNeedsYouItemsRead | null
  state: BotHostReadState
  refreshFailed: boolean
  landed: boolean
  pending: boolean
  retry: () => void
} {
  const read = useBotHostRead(needsYouItemsRead, bot, undefined, NEEDS_YOU_ITEMS_KINDS, rereadHeld)
  const pending = useBotHostReadPending(needsYouItemsRead, bot)
  return { read, ...useBotHostReadState(needsYouItemsRead, bot), pending }
}

/** Whether `read` is the bot's Needs you list as of now, without subscribing. */
export function isBotNeedsYouItemsReadCurrent(bot: BotRef, read: BotNeedsYouItemsRead): boolean {
  const key = botRefKey(bot)
  return (
    needsYouItemsRead.snapshot(key) === read &&
    needsYouItemsRead.landed(key) &&
    !needsYouItemsRead.pending(key) &&
    !needsYouItemsRead.refreshFailed(key)
  )
}

/** The `botRefKey`s, keyed as in `bots`, whose latest Needs you read failed, joined by `\u0001`. */
export function useFailedBotNeedsYouItemsReads(bots: ReadonlyMap<string, BotRef>): string {
  const subscribe = useCallback(
    (listener: () => void) => {
      const closes = [...bots.values()].map((bot) => needsYouItemsRead.subscribe(bot, listener))
      return () => closes.forEach((close) => close())
    },
    [bots]
  )
  const read = (): string =>
    [...bots.keys()]
      .filter(
        (key) => needsYouItemsRead.state(key) === 'failed' || needsYouItemsRead.refreshFailed(key)
      )
      .join('\u0001')
  return useSyncExternalStore(subscribe, read, read)
}

export function currentBotNeedsYouItems(bot: BotRef): BotNeedsYouItemsRead | null {
  const read = needsYouItemsRead.snapshot(botRefKey(bot))
  return read && isBotNeedsYouItemsReadCurrent(bot, read) ? read : null
}

/** The bot's Needs you items as Activity last read them, without subscribing; null until read. */
export function botNeedsYouItemsLastRead(bot: BotRef): readonly BotItem[] | null {
  return needsYouItemsRead.snapshot(botRefKey(bot))?.items ?? null
}

/** One chat-scoped items read on demand when opening a bot's chat row whose item is not in the Needs you cache. */
export function readBotChatItems(bot: BotRef, chatId: string): Promise<BotNeedsYouItemsRead> {
  return callBotRpc(bot, 'bots.items.owner.list', {
    botId: bot.id,
    chatId,
    summary: true
  })
}

/** Shared with Activity, one list per owner even when a transcript includes several bots. */
export function useBotNeedsYouLists(
  bots: readonly BotRef[]
): readonly (BotNeedsYouItemsRead | null)[] {
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = bots.map((bot) => {
        const close = needsYouItemsRead.subscribe(bot, notify)
        const unwatch = watchBotHostRead(needsYouItemsRead, bot)
        const key = botRefKey(bot)
        if (
          (!needsYouItemsRead.landed(key) || needsYouItemsRead.refreshFailed(key)) &&
          !needsYouItemsRead.reading(key)
        ) {
          needsYouItemsRead.request(bot)
        }
        return () => {
          unwatch()
          close()
        }
      })
      return () => stops.forEach((stop) => stop())
    },
    [bots]
  )
  const snapshot = useShallow((owners: readonly BotRef[]) =>
    owners.map((bot) => {
      const key = botRefKey(bot)
      return needsYouItemsRead.landed(key) && !needsYouItemsRead.refreshFailed(key)
        ? needsYouItemsRead.snapshot(key)
        : null
    })
  )
  return useSyncExternalStore(subscribe, () => snapshot(bots))
}
