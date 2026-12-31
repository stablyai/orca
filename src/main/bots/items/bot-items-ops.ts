// The items store's calls the bots DB worker answers, and their async shape on the main side. Each
// call is one request, and each write is one transaction in the worker.
import type { BotItemsStore } from './bot-items-store'
import type { Bot } from '#shared/bot-types'
import type { BotNeedsYouCounts } from '#shared/bots/core/bot-change-scope'
import { botItemStaleDays } from '#shared/bots/bot-item-groups'

export const BOT_ITEMS_READ_OPS = [
  'get',
  'getStatus',
  'byNumber',
  'newestNumber',
  'links',
  'events',
  'eventsBefore',
  'linksTo',
  'itemsLinking',
  'activeCleanupHolds',
  'reportFact',
  'itemSlackOrigin',
  'titleWhen',
  'madeActsFor',
  'slackIntentsDirty',
  'slackIntentsDirtyPage',
  'slackIntentsOpen',
  'slackIntentsForItem',
  'linkedDispatchRefs',
  'workingDispatchItemUids',
  'list',
  'chatsHoldingItems',
  'openInChats',
  'needsYou',
  'markFacts',
  'ownerStatusTargets',
  'viewRows',
  'showRows',
  'ownerShowRows',
  'closes',
  'nextWaitingCheckBackAt',
  'usageLimitWaitUids',
  'ownerCommentByRequest',
  'latestEventId',
  'getWithWishes',
  'wishText',
  'owedMail',
  'owedCommentAttachmentUploads',
  'commentAttachmentUploads',
  'prWatchByPr'
] as const

const BOT_ITEMS_WRITE_OPS = [
  'ackSlackIntent',
  'setSlackIntentCard',
  'retireSlackIntents',
  'reconcileSlackIntents',
  'add',
  'set',
  'comment',
  'close',
  'link',
  'reassign',
  'linkStartedWorker',
  'usageLimitWait',
  'waitEnded',
  'waitingCheckBacks',
  'orcaComment',
  'ownerComment',
  'ownerStatus',
  'ownerSnooze',
  'makeWish',
  'reviseWish',
  'endWish',
  'markMailSent',
  'prWatchArm',
  'prWatchUpdate',
  'prWatchMarkTerminal',
  'prWatchSync',
  'prWatchForgetBot',
  'forgetBot'
] as const

export const BOT_ITEMS_OPS = [
  ...BOT_ITEMS_READ_OPS,
  ...BOT_ITEMS_WRITE_OPS
] as const satisfies readonly (keyof BotItemsStore)[]

export function isBotItemsWriteOp(op: string): boolean {
  return BOT_ITEMS_WRITE_OPS.some((entry) => entry === op)
}

export type BotItemsOp = (typeof BOT_ITEMS_OPS)[number]

// Only display reads may pass writes already queued by the caller.
const BOT_ITEMS_READ_ONLY_OPS: ReadonlySet<BotItemsOp> = new Set([
  'ownerShowRows',
  'showRows',
  'viewRows',
  'list'
])

export function isBotItemsReadOnlyOp(op: string): op is BotItemsOp {
  return isBotItemsOp(op) && BOT_ITEMS_READ_ONLY_OPS.has(op)
}

type BotItemsRemoteMethod<K extends BotItemsOp> = K extends 'ownerShowRows'
  ? (
      query: Parameters<BotItemsStore['ownerShowRows']>[0],
      signal?: AbortSignal
    ) => Promise<ReturnType<BotItemsStore['ownerShowRows']>>
  : BotItemsStore[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never

/** The store as the main side reaches it: every call answered by the worker. */
export type BotItemsRemote = {
  [K in BotItemsOp]: BotItemsRemoteMethod<K>
} & {
  // One-argument adapters lack the projection. Callers must distinguish absent from null.
  get(
    uid: string,
    answerForBot: string
  ): Promise<{ chatId: string; sibling?: string | null } | null>
}

export type BotNeedsYouCountOptions = {
  legacy?: boolean
  teammate?: { accountId: string; botId: string } | null
  /** The teammate may decide the bot's wishes, so those wait on them too. */
  wishes?: boolean
}

export function readBotNeedsYouCounts(
  store: BotItemsRemote | null,
  bots: readonly Bot[],
  now: number,
  { legacy, teammate, wishes }: BotNeedsYouCountOptions
): BotNeedsYouCounts | Promise<BotNeedsYouCounts> {
  if (!store) {
    return { counts: {}, othersLast: {}, at: now }
  }
  const scopedBots = teammate ? bots.filter(({ id }) => id === teammate.botId) : bots
  const legacyDays = legacy
    ? Object.fromEntries(scopedBots.map((bot) => [bot.id, botItemStaleDays(bot.itemsStale)]))
    : undefined
  return store.needsYou(
    scopedBots.map(({ id }) => id),
    now,
    legacyDays,
    teammate
      ? { actsForAccounts: [teammate.accountId], wishes: wishes === true }
      : { actsForAccounts: null, wishes: true }
  )
}

/** Wraps each store call on the main side, as a caller that tracks writes needs. */
export type BotItemsCallWrap = (
  op: BotItemsOp,
  run: () => Promise<unknown>,
  args?: readonly unknown[]
) => Promise<unknown>

export function isBotItemsOp(op: string): op is BotItemsOp {
  return BOT_ITEMS_OPS.some((entry) => entry === op)
}

/** Runs one call the client sent; `BotItemsRemote` gives each op its own method's arguments. */
export function callBotItemsOp(
  store: BotItemsStore,
  op: BotItemsOp,
  args: readonly unknown[]
): unknown {
  const method: (...args: never[]) => unknown = store[op]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the args crossed the worker boundary from a BotItemsRemote call of this same op.
  return method.apply(store, args as never[])
}
