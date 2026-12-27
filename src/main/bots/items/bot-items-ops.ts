// The items store's calls the bots DB worker answers, and their async shape on the main side. Each
// call is one request, and each write is one transaction in the worker.
import type { BotItemsStore } from './bot-items-store'
import type { Bot } from '../../../shared/bot-types'
import type { BotNeedsYouCounts } from '../../../shared/bots/core/bot-change-scope'
import { botItemStaleDays } from '../../../shared/bots/bot-item-groups'

export const BOT_ITEMS_OPS = [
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
  'madeActsFor',
  'slackIntentsDirty',
  'slackIntentsDirtyPage',
  'slackIntentsOpen',
  'slackIntentsForItem',
  'ackSlackIntent',
  'retireSlackIntents',
  'reconcileSlackIntents',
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
  'add',
  'set',
  'comment',
  'close',
  'link',
  'reassign',
  'linkStartedWorker',
  'usageLimitWait',
  'waitEnded',
  'nextWaitingCheckBackAt',
  'waitingCheckBacks',
  'usageLimitWaitUids',
  'orcaComment',
  'ownerComment',
  'ownerCommentByRequest',
  'ownerStatus',
  'ownerSnooze',
  'latestEventId',
  'owedMail',
  'owedCommentAttachmentUploads',
  'commentAttachmentUploads',
  'markMailSent',
  'prWatchByPr',
  'prWatchArm',
  'prWatchUpdate',
  'prWatchMarkTerminal',
  'prWatchSync',
  'prWatchForgetBot',
  'forgetBot'
] as const satisfies readonly (keyof BotItemsStore)[]

export type BotItemsOp = (typeof BOT_ITEMS_OPS)[number]

/** Exhaustive read/write classification so every new BotItemsOp decides WAL reader routing at typecheck time. */
const BOT_ITEMS_OP_READ_ONLY: Record<BotItemsOp, boolean> = {
  get: true,
  getStatus: true,
  byNumber: true,
  newestNumber: true,
  links: true,
  events: true,
  eventsBefore: true,
  linksTo: true,
  itemsLinking: true,
  activeCleanupHolds: true,
  reportFact: true,
  itemSlackOrigin: true,
  madeActsFor: true,
  slackIntentsDirty: true,
  slackIntentsDirtyPage: true,
  slackIntentsOpen: true,
  slackIntentsForItem: true,
  ackSlackIntent: false,
  retireSlackIntents: false,
  reconcileSlackIntents: false,
  linkedDispatchRefs: true,
  workingDispatchItemUids: true,
  list: true,
  chatsHoldingItems: true,
  openInChats: true,
  needsYou: true,
  markFacts: true,
  ownerStatusTargets: true,
  viewRows: true,
  showRows: true,
  ownerShowRows: true,
  closes: true,
  add: false,
  set: false,
  comment: false,
  close: false,
  link: false,
  reassign: false,
  linkStartedWorker: false,
  usageLimitWait: false,
  waitEnded: false,
  nextWaitingCheckBackAt: true,
  waitingCheckBacks: false,
  usageLimitWaitUids: true,
  orcaComment: false,
  ownerComment: false,
  ownerCommentByRequest: true,
  ownerStatus: false,
  ownerSnooze: false,
  latestEventId: true,
  owedMail: true,
  owedCommentAttachmentUploads: true,
  commentAttachmentUploads: true,
  markMailSent: false,
  prWatchByPr: true,
  prWatchArm: false,
  prWatchUpdate: false,
  prWatchMarkTerminal: false,
  prWatchSync: false,
  prWatchForgetBot: false,
  forgetBot: false
}

export const BOT_ITEMS_READ_ONLY_OPS: ReadonlySet<BotItemsOp> = new Set(
  BOT_ITEMS_OPS.filter((op) => BOT_ITEMS_OP_READ_ONLY[op])
)

export function isBotItemsReadOnlyOp(op: string): op is BotItemsOp {
  return isBotItemsOp(op) && BOT_ITEMS_READ_ONLY_OPS.has(op)
}

/** The store as the main side reaches it: every call answered by the worker. */
export type BotItemsRemote = {
  [K in BotItemsOp]: BotItemsStore[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never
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
}

export function readBotNeedsYouCounts(
  store: BotItemsRemote | null,
  bots: readonly Bot[],
  now: number,
  { legacy, teammate }: BotNeedsYouCountOptions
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
    { actsForAccounts: teammate ? [teammate.accountId] : null }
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
