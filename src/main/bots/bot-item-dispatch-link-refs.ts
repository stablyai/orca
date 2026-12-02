// Never-shrinking pre-filter of Dispatches any item links, held on main so unlinked Dispatch
// updates skip the bots DB worker. Every BotItemsOp is classified exhaustively below so a new op
// fails typecheck until its link effect is handled; only reopening the store reloads from SQLite.
import type { BotItemsCallWrap, BotItemsOp, BotItemsRemote } from './bot-items-ops'

type BotItemsDispatchLinkBehavior = 'neutral' | 'add' | 'link' | 'linkStartedWorker'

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
  madeActsFor: 'neutral',
  linkedDispatchRefs: 'neutral',
  workingDispatchItemUids: 'neutral',
  list: 'neutral',
  needsYou: 'neutral',
  viewRows: 'neutral',
  showRows: 'neutral',
  closes: 'neutral',
  usageLimitWaitUids: 'neutral',
  ownerCommentByRequest: 'neutral',
  latestEventId: 'neutral',
  owedMail: 'neutral',
  owedCommentAttachmentUploads: 'neutral',
  // Writes that never insert rows into item_links
  set: 'neutral',
  comment: 'neutral',
  close: 'neutral',
  usageLimitWait: 'neutral',
  waitEnded: 'neutral',
  orcaComment: 'neutral',
  ownerComment: 'neutral',
  ownerStatus: 'neutral',
  ownerSnooze: 'neutral',
  markMailSent: 'neutral',
  // Writes that insert rows into item_links
  add: 'add',
  link: 'link',
  linkStartedWorker: 'linkStartedWorker'
}

function extractDispatchRefsFromLinks(links: unknown): string[] {
  if (!Array.isArray(links)) {
    return []
  }
  const refs: string[] = []
  for (const entry of links) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { kind?: unknown }).kind === 'dispatch' &&
      typeof (entry as { ref?: unknown }).ref === 'string'
    ) {
      refs.push((entry as { ref: string }).ref)
    }
  }
  return refs
}

function extractAddedDispatchRefs(
  behavior: Exclude<BotItemsDispatchLinkBehavior, 'neutral'>,
  args?: readonly unknown[]
): string[] {
  if (!args) {
    return []
  }
  if (behavior === 'add') {
    const input = args[0]
    return typeof input === 'object' && input !== null
      ? extractDispatchRefsFromLinks((input as { links?: unknown }).links)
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
  open: (around: BotItemsCallWrap) => BotItemsRemote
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
    if (behavior !== 'neutral') {
      // Record before awaiting so a concurrent flush sees the ref; a rejected write costs one indexed `linksTo`.
      recordDispatchRefs(extractAddedDispatchRefs(behavior, args))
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
