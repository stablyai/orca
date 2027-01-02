// An In progress item whose every live worker stopped on its agent's usage limit is Waiting on the
// soonest continue, said in the text; once a worker isn't stopped, Orca's own wait goes back to In
// progress. Driven by the chat host's status feed (the same stops the sidebar shows), worker and item
// changes, and the automation scheduler's existing minute tick for a reset that passes unannounced.
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { isLiveBotItemWorker } from '#shared/bots/items/bot-items'
import { AUTO_CONTINUE_GRACE_MS, usageLimitStopOf } from '#shared/bots/core/bot-usage-limit-stop'
import type { BotItemLinkJoin } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** A session's stop: its agent, when it ends (Orca's continue, else the reset) and whether Orca
 *  continues it. */
type BotUsageLimitCut = { agent: string; at: number; auto: boolean }

/** What an item waits on when every live worker (by its session) is stopped; null when one isn't, or
 *  none is live. */
function botItemUsageLimitWaitText(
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

type BotItemUsageLimitDeps = {
  /** The profile's items store, only once it has a file. */
  store: () => BotItemUsageLimitStore | null
  join: Pick<BotItemLinkJoin, 'readLinkedWorkers' | 'linkView'>
  /** A worker's (its newest Dispatch's) chat session root; null for one with no chat. */
  sessionOf: (dispatchId: string) => string | null
  /** A chat session's lineage root, which `sessionOf` answers in. */
  root: (sessionId: string) => string
  /** Optional check for whether an agent's live quota is no longer exhausted. */
  isAgentQuotaAvailable?: (agent: string) => boolean
  /** Items Orca moved. */
  changed: (items: readonly BotItemRecord[]) => void
}

function waitNoteOf(event: BotItemEventRecord | undefined): string | null {
  return typeof event?.data.note === 'string' ? event.data.note : null
}

/** Each In progress or Waiting item with workers waits or goes back as its workers' stops say.
 *  Report each move even if a later write fails. Return true if a concurrent edit needs a new pass. */
async function moveItemsOnUsageLimits(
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

function cutOf(summary: AgentSessionStatusSummary, now: number): BotUsageLimitCut | null {
  const stop = usageLimitStopOf(summary, now)
  return stop ? { agent: summary.agent, at: stop.at, auto: stop.auto } : null
}

function sameCut(a: BotUsageLimitCut | undefined, b: BotUsageLimitCut | null | undefined): boolean {
  if (!a && !b) {
    return true
  }
  return Boolean(a && b && a.at === b.at && a.auto === b.auto && a.agent === b.agent)
}

/** The host's stopped sessions by root, and the items they move. One pass at a time; a trigger during
 *  one runs it again, and a failed pass is tried again at the next trigger, never in a loop. */
export class BotItemUsageLimitWaits {
  private readonly cuts = new Map<string, BotUsageLimitCut>()
  private readonly summariesByRoot = new Map<string, Map<string, AgentSessionStatusSummary>>()
  private readonly rootBySession = new Map<string, string>()
  private nextCutExpiryAt = Number.POSITIVE_INFINITY
  private running: Promise<void> | null = null
  private again = false
  /** Retry a failed or stale pass on the next trigger, even with no stop left. */
  private retry = false
  private unwatch: (() => void) | null = null

  constructor(private readonly deps: BotItemUsageLimitDeps) {}

  /** Follows the chat host's status feed, the host it is now and any it becomes. */
  start(): void {
    if (this.unwatch) {
      return
    }
    let unsubscribe: (() => void) | undefined
    const boot = (): void => {
      this.clearState()
      unsubscribe?.()
      unsubscribe = getStructuredAgentSessionHost()?.subscribeStatus({
        id: 'bot-item-usage-limit-waits',
        rowsOnly: true,
        emit: (event) => this.saw(event)
      })
    }
    const stopHost = onStructuredAgentSessionHostChanged(boot)
    boot()
    this.unwatch = () => {
      stopHost()
      unsubscribe?.()
    }
  }

  stop(): void {
    this.unwatch?.()
    this.unwatch = null
    this.clearState()
  }

  saw(event: AgentSessionStatusEvent, now = Date.now()): void {
    if (event.type === 'snapshot') {
      // Naming-only snapshots carry no status rows; ignore them so renames neither drop stops nor scan items.
      if (
        event.sessions.length === 0 &&
        (event.namingActiveSessionIds !== undefined || event.conversationNames !== undefined)
      ) {
        return
      }
      // Merge snapshots like agent-session-status-snapshot-fold: only `removed` or a host swap drops rows.
      const touched = new Set<string>()
      for (const session of event.sessions) {
        const { root, previousRoot } = this.recordSummary(session)
        touched.add(root)
        if (previousRoot) {
          touched.add(previousRoot)
        }
      }
      for (const root of touched) {
        this.reconcileRoot(root, now)
      }
      if (now >= this.nextCutExpiryAt) {
        this.reconcileActiveCuts(now, false)
      }
      this.refreshNextCutExpiry()
      // A status snapshot always passes: a wait saved before a restart may outlive every stop.
      this.run()
      return
    }
    if (event.type === 'status') {
      const { root, previousRoot } = this.recordSummary(event.session)
      const rootChanged = this.reconcileRoot(root, now)
      const prevChanged = Boolean(
        previousRoot && previousRoot !== root && this.reconcileRoot(previousRoot, now)
      )
      const expired = now >= this.nextCutExpiryAt && this.reconcileActiveCuts(now, false)
      if (rootChanged || prevChanged || expired) {
        this.refreshNextCutExpiry()
        this.run()
      }
      return
    }
    if (event.type === 'removed') {
      // A deleted chat's sessions: their roots' cuts are read again without them.
      let changed = false
      for (const sessionId of event.sessionIds) {
        const root = this.dropSession(sessionId)
        changed = (root !== undefined && this.reconcileRoot(root, now)) || changed
      }
      if (changed) {
        this.refreshNextCutExpiry()
        this.run()
      }
      return
    }
    if (this.reconcileActiveCuts(now, false)) {
      this.refreshNextCutExpiry()
      this.run()
    }
  }

  /** A minute passed: a stop whose time has come ends even when its session says nothing new. */
  tick(now = Date.now()): void {
    if ((this.cuts.size > 0 || this.retry) && this.reconcileActiveCuts(now, this.retry)) {
      this.refreshNextCutExpiry()
      this.run()
    }
  }

  /** A worker or an item changed: while any session is stopped, its items are looked at again. */
  recheck(now = Date.now()): void {
    if (this.cuts.size > 0 || this.retry) {
      if (this.deps.isAgentQuotaAvailable) {
        this.reconcileActiveCuts(now, false)
        this.refreshNextCutExpiry()
      }
      this.run()
    }
  }

  /** Settles once the passes started so far are done. */
  async settled(): Promise<void> {
    await this.running
  }

  private clearState(): void {
    this.summariesByRoot.clear()
    this.rootBySession.clear()
    this.cuts.clear()
    this.nextCutExpiryAt = Number.POSITIVE_INFINITY
  }

  private recordSummary(session: AgentSessionStatusSummary) {
    const root = this.deps.root(session.sessionId)
    const previousRoot = this.rootBySession.get(session.sessionId)
    if (previousRoot && previousRoot !== root) {
      this.dropSession(session.sessionId)
    }
    this.rootBySession.set(session.sessionId, root)
    const group = this.summariesByRoot.get(root) ?? new Map<string, AgentSessionStatusSummary>()
    group.set(session.sessionId, session)
    this.summariesByRoot.set(root, group)
    return { root, previousRoot }
  }

  /** Forgets a session's summary, returning the root it was under. */
  private dropSession(sessionId: string): string | undefined {
    const root = this.rootBySession.get(sessionId)
    if (root === undefined) {
      return undefined
    }
    this.rootBySession.delete(sessionId)
    const group = this.summariesByRoot.get(root)
    group?.delete(sessionId)
    if (group?.size === 0) {
      this.summariesByRoot.delete(root)
    }
    return root
  }

  // A lineage's newest session speaks for it: a running continuation clears an older one's stop.
  private rootCut(root: string, now: number): BotUsageLimitCut | null {
    const group = this.summariesByRoot.get(root)
    let newest: AgentSessionStatusSummary | undefined
    for (const summary of group?.values() ?? []) {
      if (!newest || summary.updatedAt > newest.updatedAt) {
        newest = summary
      }
    }
    if (!newest || this.deps.isAgentQuotaAvailable?.(newest.agent)) {
      return null
    }
    return cutOf(newest, now)
  }

  private reconcileRoot(root: string, now: number): boolean {
    const next = this.rootCut(root, now)
    if (sameCut(this.cuts.get(root), next)) {
      return false
    }
    if (next) {
      this.cuts.set(root, next)
    } else {
      this.cuts.delete(root)
    }
    return true
  }

  private reconcileActiveCuts(now: number, force: boolean): boolean {
    let changed = false
    for (const root of this.cuts.keys()) {
      changed = this.reconcileRoot(root, now) || changed
    }
    return changed || force
  }

  private refreshNextCutExpiry(): void {
    let soonest = Number.POSITIVE_INFINITY
    for (const cut of this.cuts.values()) {
      // Mirrors usageLimitStopOf: an auto stop holds through its grace, so expiring sooner rescans every cut per event.
      soonest = Math.min(soonest, cut.at + (cut.auto ? AUTO_CONTINUE_GRACE_MS : 0))
    }
    this.nextCutExpiryAt = soonest
  }

  private run(): void {
    this.again = true
    this.running ??= (async () => {
      while (this.again) {
        this.again = false
        const store = this.deps.store()
        if (!store) {
          return
        }
        this.retry = false
        this.retry = await moveItemsOnUsageLimits(
          store,
          this.deps.join,
          this.deps.sessionOf,
          new Map(this.cuts),
          this.deps.changed
        ).catch((error: unknown) => {
          console.warn('[bots] items: usage-limit wait failed', error)
          return true
        })
      }
    })().finally(() => {
      this.running = null
      // A trigger after the loop's last check starts the next pass.
      if (this.again) {
        this.run()
      }
    })
  }
}
