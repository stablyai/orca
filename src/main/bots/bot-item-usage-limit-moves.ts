// What an item waits on while its workers are stopped on usage limits, and one pass moving items
// between In progress and Waiting as those stops say.
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { isLiveBotItemWorker } from '../../shared/bots/bot-items'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemUsageLimitDeps } from './bot-item-usage-limit-wait'

/** A session's stop: its agent, when it ends (Orca's continue, else the reset) and whether Orca
 *  continues it. */
export type BotUsageLimitCut = { agent: string; at: number; auto: boolean }

/** What an item waits on when every live worker (by its session) is stopped; null when one isn't, or
 *  none is live. */
export function botItemUsageLimitWaitText(
  liveSessions: readonly (string | null)[],
  cuts: ReadonlyMap<string, BotUsageLimitCut>,
  locale?: string
): string | null {
  const stops = liveSessions.map((id) => (id === null ? undefined : cuts.get(id)))
  if (stops.length === 0 || stops.some((stop) => stop === undefined)) {
    return null
  }
  const soonest = stops.reduce((a, b) => (b!.at < a!.at ? b : a))!
  const agent = tuiAgentDisplayName(soonest.agent) ?? soonest.agent
  const when = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(soonest.at))
  return soonest.auto ? `${agent} continues ${when}` : `${agent} usage resets ${when}`
}

/** The store calls a pass makes. */
export type BotItemUsageLimitStore = Pick<
  BotItemsRemote,
  'workingDispatchItemUids' | 'viewRows' | 'usageLimitWait' | 'usageLimitWaitUids'
>

function waitNoteOf(event: BotItemEventRecord | undefined): string | null {
  return typeof event?.data.note === 'string' ? event.data.note : null
}

/** Each In progress or Waiting item with workers waits or goes back as its workers' stops say.
 *  Report each move even if a later write fails. Return true if a concurrent edit needs a new pass. */
export async function moveItemsOnUsageLimits(
  store: BotItemUsageLimitStore,
  join: BotItemUsageLimitDeps['join'],
  sessionOf: BotItemUsageLimitDeps['sessionOf'],
  cuts: ReadonlyMap<string, BotUsageLimitCut>,
  moved: (items: readonly BotItemRecord[]) => void
): Promise<boolean> {
  const savedWaits = new Set(await store.usageLimitWaitUids())
  const uids = new Set(savedWaits)
  if (cuts.size > 0) {
    for (const uid of await store.workingDispatchItemUids()) {
      uids.add(uid)
    }
  }
  if (uids.size === 0) {
    return false
  }
  const rows = await store.viewRows([...uids])
  const items = rows.items.filter(
    (item) => item.status === 'working' || (item.status === 'waiting' && savedWaits.has(item.uid))
  )
  const links: typeof rows.links = cuts.size > 0 ? rows.links : {}
  const refs = [
    ...new Set(
      items.flatMap((item) =>
        (links[item.uid] ?? []).flatMap((link) => (link.kind === 'dispatch' ? [link.ref] : []))
      )
    )
  ]
  const workers =
    refs.length > 0 ? await join.readLinkedWorkers(refs, { pullRequests: false }) : new Map()
  const done: BotItemRecord[] = []
  let stale = false
  let failure: unknown = null
  for (const item of items) {
    const live = (links[item.uid] ?? []).flatMap((link) => {
      const read = workers.get(link.ref)
      const view = link.kind === 'dispatch' ? join.linkView(link, read) : null
      return view?.kind === 'dispatch' && isLiveBotItemWorker(view.state)
        ? [sessionOf(read?.worker?.dispatchId ?? link.ref)]
        : []
    })
    const text = botItemUsageLimitWaitText(live, cuts)
    if (
      (item.status === 'working' && text === null) ||
      (item.status === 'waiting' && text !== null && waitNoteOf(rows.waits[item.uid]) === text)
    ) {
      continue
    }
    await store.usageLimitWait(item.uid, text, undefined, item.version).then(
      (result) => (result === 'stale' ? (stale = true) : result !== null && done.push(item)),
      (error: unknown) => (failure ??= error)
    )
  }
  moved(done)
  if (failure !== null) {
    throw failure
  }
  return stale
}
