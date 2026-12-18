// Never-shrinking pre-filter of Dispatches any item links, held on main so unlinked Dispatch
// updates skip the bots DB worker. Every BotItemsOp is classified exhaustively below so a new op
// fails typecheck until its link effect is handled; only reopening the store reloads from SQLite.
import type { BotItemsCallWrap, BotItemsOp, BotItemsRemote } from './bot-items-ops'
import type { BotItemWriteRevisions } from './bot-item-write-revisions'

type BotItemsDispatchLinkBehavior =
  | 'neutral'
  | 'write'
  | 'add'
  | 'link'
  | 'linkStartedWorker'
  | 'importMigration'

const OP_LINK_BEHAVIOR: Record<BotItemsOp, BotItemsDispatchLinkBehavior> = {
  // Reads
  get: 'neutral',
  getStatus: 'neutral',
  byNumber: 'neutral',
  newestNumber: 'neutral',
  links: 'neutral',
  events: 'neutral',
  eventsBefore: 'neutral',
  linksTo: 'neutral',
  itemsLinking: 'neutral',
  activeCleanupHolds: 'neutral',
  reportFact: 'neutral',
  itemSlackOrigin: 'neutral',
  madeActsFor: 'neutral',
  slackIntentsDirty: 'neutral',
  slackIntentsDirtyPage: 'neutral',
  slackIntentsOpen: 'neutral',
  slackIntentsForItem: 'neutral',
  ackSlackIntent: 'neutral',
  retireSlackIntents: 'neutral',
  reconcileSlackIntents: 'neutral',
  linkedDispatchRefs: 'neutral',
  workingDispatchItemUids: 'neutral',
  list: 'neutral',
  chatsHoldingItems: 'neutral',
  openInChats: 'neutral',
  needsYou: 'neutral',
  markFacts: 'neutral',
  ownerStatusTargets: 'neutral',
  viewRows: 'neutral',
  showRows: 'neutral',
  closes: 'neutral',
  nextWaitingCheckBackAt: 'neutral',
  usageLimitWaitUids: 'neutral',
  ownerCommentByRequest: 'neutral',
  latestEventId: 'neutral',
  owedMail: 'neutral',
  owedCommentAttachmentUploads: 'neutral',
  prWatchByPr: 'neutral',
  prWatchArm: 'neutral',
  prWatchUpdate: 'neutral',
  prWatchMarkTerminal: 'neutral',
  prWatchSync: 'neutral',
  prWatchForgetBot: 'neutral',
  // Writes that never insert rows into item_links
  set: 'write',
  comment: 'write',
  close: 'write',
  reassign: 'write',
  usageLimitWait: 'write',
  waitEnded: 'write',
  waitingCheckBacks: 'write',
  orcaComment: 'write',
  ownerComment: 'write',
  ownerStatus: 'write',
  ownerSnooze: 'write',
  markMailSent: 'write',
  forgetBot: 'write',
  // Writes that insert rows into item_links
  add: 'add',
  link: 'link',
  linkStartedWorker: 'linkStartedWorker',
  // Bot migration export/check/import
  exportBotMigration: 'neutral',
  checkMigrationCollisions: 'neutral',
  importBotMigration: 'importMigration'
}

function isDispatchLink(entry: unknown): entry is { kind: 'dispatch'; ref: string } {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'kind' in entry &&
    entry.kind === 'dispatch' &&
    'ref' in entry &&
    typeof entry.ref === 'string'
  )
}

function extractDispatchRefsFromLinks(links: unknown): string[] {
  return Array.isArray(links) ? links.filter(isDispatchLink).map((link) => link.ref) : []
}

function extractAddedDispatchRefs(
  behavior: Exclude<BotItemsDispatchLinkBehavior, 'neutral' | 'write'>,
  args?: readonly unknown[]
): string[] {
  if (!args) {
    return []
  }
  if (behavior === 'importMigration') {
    const input = args[0]
    const bundle =
      typeof input === 'object' && input !== null && 'bundle' in input ? input.bundle : null
    const itemLinks =
      typeof bundle === 'object' && bundle !== null && 'itemLinks' in bundle
        ? bundle.itemLinks
        : null
    return extractDispatchRefsFromLinks(itemLinks)
  }
  if (behavior === 'add') {
    const input = args[0]
    return typeof input === 'object' && input !== null && 'links' in input
      ? extractDispatchRefsFromLinks(input.links)
      : []
  }
  if (behavior === 'link') {
    return extractDispatchRefsFromLinks(args[1])
  }
  return typeof args[1] === 'string' ? [args[1]] : []
}

export type TrackedBotItems = {
  remote: BotItemsRemote
  /** Superset of Dispatch refs any item links since this store opened (pre-filter before `linksTo`). */
  linkedDispatches: () => Promise<ReadonlySet<string>>
}

/** The store `open` makes, tracking newly linked Dispatch refs in memory without full-table reloads. */
export function trackDispatchLinks(
  open: (around: BotItemsCallWrap) => BotItemsRemote,
  writes?: BotItemWriteRevisions
): TrackedBotItems {
  let cached: Set<string> | null = null
  let inFlightLoad: Promise<ReadonlySet<string>> | null = null
  const addedDuringLoad = new Set<string>()

  const recordDispatchRefs = (refs: readonly string[]): void => {
    for (const ref of refs) {
      cached?.add(ref)
      if (inFlightLoad) {
        addedDuringLoad.add(ref)
      }
    }
  }

  const remote = open(async (op, run, args) => {
    const behavior = OP_LINK_BEHAVIOR[op]
    // Per item too, for Activity mark prunes: a write to one bot's items leaves a read of another's standing.
    writes?.sent(op, args)
    if (behavior !== 'neutral') {
      // Earlier writes precede a cleanup read in the worker queue. Later writes invalidate its reply.
      writes?.bump()
      if (behavior !== 'write') {
        // Record before awaiting so a concurrent flush sees the ref; a rejected write costs one indexed `linksTo`.
        recordDispatchRefs(extractAddedDispatchRefs(behavior, args))
      }
    }
    return run()
  })

  return {
    remote,
    linkedDispatches: async () => {
      if (cached) {
        return cached
      }
      if (inFlightLoad) {
        return inFlightLoad
      }
      addedDuringLoad.clear()
      let load: Promise<ReadonlySet<string>> | null = null
      load = remote
        .linkedDispatchRefs()
        .then((refs) => {
          const merged = new Set(refs)
          for (const ref of addedDuringLoad) {
            merged.add(ref)
          }
          cached = merged
          return merged
        })
        .finally(() => {
          addedDuringLoad.clear()
          if (inFlightLoad === load) {
            inFlightLoad = null
          }
        })
      inFlightLoad = load
      return load
    }
  }
}
