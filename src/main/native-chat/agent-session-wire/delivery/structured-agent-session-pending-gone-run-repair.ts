// Host-delivery in-memory scheduler for foreground gone-run turns settled during transient outages.
import { keptRunningProviderRelayPid as keptPid } from '../../../provider-relay/app-provider-relays'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { AgentSessionJournal as Journal } from '../../agent-session-journal/journal-store'
import { openAgentSessionJournal } from '../../agent-session-journal/journal-store-factory'
import { journalIdentityFor } from '../acquisition/structured-agent-session-attach'
import { buildAtRestAuthorityCheck } from '../host/structured-agent-session-at-rest-history-refresh'
import { attachParamsForRecord } from '../host/structured-agent-session-conversation-open'
import type * as HostTypes from '../host/structured-agent-session-host-types'
import { structuredAgentSessionKeptAtOpen as isKeptAtOpen } from '../host/structured-agent-session-kept-at-open'
import * as retryPolicy from '../recovery/structured-agent-session-recovery-retry'
import * as commit from './structured-agent-session-pending-gone-run-commit'

type Ev = commit.PendingGoneRunRepairEvidence
type Entry = {
  ev: Ev
  retry: retryPolicy.RecoveryRetry
  promoted?: boolean
  uncertain?: boolean
  inFlight?: AbortController
  warned?: boolean
}
type RepairStore = Pick<
  HostTypes.StructuredAgentSessionHostDeps['store'],
  'getConversation' | 'replacedRuntime' | 'usageLimitContinueCancelReceipt' | 'onRecordsChanged'
>
type Deps = Pick<
  HostTypes.StructuredAgentSessionHostDeps,
  'journalDatabase' | 'logger' | 'agents' | 'now'
> & { store: RepairStore }
export type StructuredAgentSessionPendingGoneRunRepairs = ReturnType<
  typeof createStructuredAgentSessionPendingGoneRunRepairs
>
/** Owns Map<sessionId, Entry> and one unref'd earliest-deadline timer, disarmed when empty. */
export function createStructuredAgentSessionPendingGoneRunRepairs(input: {
  deps: Deps
  sessions: ReadonlyMap<string, HostTypes.StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  trackStart: <T>(start: Promise<T>) => Promise<T>
  runtimeState?: { startFlights?: { get: (id: string) => unknown } }
}) {
  const { deps, sessions, serialize, trackStart } = input
  const { store, journalDatabase: db, logger } = deps
  const entries = new Map<string, Entry>()
  let timer: NodeJS.Timeout | null = null
  let dueAt = Infinity
  let disposed = false
  let onRecovered: ((id: string) => void) | undefined
  const now = () => deps.now?.() ?? Date.now()
  const warn = (msg: string, sessionId: string, error: unknown) =>
    disposed ? undefined : logger.warn(msg, { scope: 'pending-gone-run-repair', sessionId, error })
  const setTimer = (due: number, force = false) => {
    if (!force && due >= dueAt) {
      return
    }
    clearTimeout(timer ?? undefined)
    timer = null
    dueAt = Infinity
    if (Number.isFinite(due) && !disposed && entries.size) {
      dueAt = due
      timer = setTimeout(tick, Math.max(0, due - now()))
      timer.unref?.()
    }
  }
  const drop = (id: string, entry?: Entry, recovered = false) => {
    const cur = entries.get(id)
    if (!cur || (entry && cur !== entry)) {
      return
    }
    entries.delete(id)
    void (entry ? undefined : cur.inFlight?.abort())
    setTimer(entries.size ? dueAt : Infinity, !entries.size)
    void (recovered ? onRecovered?.(id) : undefined)
  }
  const valid = (id: string, ev: Ev) => {
    const r = store.getConversation(id)
    return r && commit.authorityMatchesPendingRepair(r, ev, store.replacedRuntime(id)) ? r : null
  }
  const stopRecords = store.onRecordsChanged?.((ids) =>
    ids.forEach((id) => {
      const e = entries.get(id)
      if (!disposed && e && !valid(id, e.ev)) {
        drop(id)
      }
    })
  )
  const liveAuth = (id: string, entry: Entry, sig: AbortSignal) => {
    const ok = () => {
      const s1 = disposed || sig.aborted || entries.get(id) !== entry || sessions.get(id)?.child
      const s2 = input.runtimeState?.startFlights?.get(id) !== undefined || keptPid(id) !== null
      return s1 || s2 ? null : valid(id, entry.ev)
    }
    const record = ok()
    const onStale = () => {
      if (!ok()) {
        throw new Error('session-repair-superseded')
      }
    }
    return record ? { record, check: buildAtRestAuthorityCheck(store, record, onStale) } : null
  }
  const openTemp = (id: string, r: NonNullable<ReturnType<Deps['store']['getConversation']>>) => {
    const req = {
      clientOperationId: `pending-gone-run-repair:${id}`,
      expectedRuntimeFence: r.currentFence
    }
    const identity = journalIdentityFor(r, attachParamsForRecord(r, req))
    return openAgentSessionJournal({ identity, database: db })
  }
  const withJournal = <T extends string>(
    id: string,
    entry: Entry,
    signal: AbortSignal,
    fn: (ctx: commit.PendingGoneRunCommitCtx) => Promise<T>
  ) =>
    serialize(id, async (): Promise<T | 'cancel'> => {
      const live = liveAuth(id, entry, signal)
      const adopted = sessions.get(id)
      if (!live || adopted?.child || (await isKeptAtOpen(live.record))) {
        return 'cancel'
      }
      live.check()
      if (!adopted && (await db.sessionEpoch(id, { signal })) !== entry.ev.epoch) {
        return 'cancel'
      }
      live.check()
      const temp = adopted ? null : await openTemp(id, live.record)
      try {
        live.check()
        const j = adopted?.journal ?? temp!
        return await fn({
          store,
          sessions,
          j,
          r: live.record,
          adopted,
          check: live.check,
          signal
        })
      } finally {
        const msg = 'closing a temporary gone-run repair journal failed'
        await temp?.close().catch((e: unknown) => warn(msg, id, e))
      }
    })
  async function runOne(id: string, entry: Entry): Promise<void> {
    const ctl = new AbortController()
    entry.inFlight = ctl
    const cur = () => !disposed && !ctl.signal.aborted && entries.get(id) === entry
    const defer = () => (entry.retry = retryPolicy.deferRecovery(now(), entry.retry))
    try {
      const pre = liveAuth(id, entry, ctl.signal)
      const reg = pre && deps.agents?.registration(pre.record.provider)
      const prove = reg?.adapter.proveGoneRunUsageLimit
      if (!pre || !prove || (await isKeptAtOpen(pre.record))) {
        return drop(id, entry)
      }
      const { ev } = entry
      if (cur() && entry.uncertain) {
        const st = await withJournal(id, entry, ctl.signal, async ({ j, check }) => {
          const res = await commit.readPendingGoneRunTurnStatus(j, ev)
          check()
          return res.kind
        })
        if (st !== 'eligible') {
          return drop(id, entry, st === 'committed')
        }
        entry.uncertain = false
      }
      const reads = journalSqlReads(db.readers, id)
      const arg = { ...ev, record: pre.record, reads, assertCurrent: pre.check, signal: ctl.signal }
      const proof = cur() ? await prove(arg) : null
      if (!proof || !cur()) {
        return
      }
      if (proof.kind !== 'usage-limit') {
        return void (proof.kind === 'no-match' ? drop(id, entry) : defer())
      }
      const out = await withJournal(id, entry, ctl.signal, (c) =>
        commit.executePendingGoneRunCommit(c, ev, proof)
      )
      return void (out === 'uncertain'
        ? ((entry.uncertain = true), defer())
        : drop(id, entry, out === 'committed'))
    } catch (error) {
      if (!cur()) {
        return
      }
      const sup = error instanceof Error && error.message.startsWith('session-')
      if (retryPolicy.isPermanentJournalFailure(error) || sup) {
        return drop(id, entry)
      }
      if (!entry.warned) {
        entry.warned = true
        warn('retrying foreground gone-run repair failed', id, error)
      }
      defer()
    } finally {
      entry.inFlight = entry.inFlight === ctl ? undefined : entry.inFlight
      void (cur() ? setTimer(entry.retry.due) : undefined)
    }
  }
  function tick(): void {
    setTimer(Infinity, true)
    const at = now()
    let next = Infinity
    for (const [id, e] of disposed ? [] : entries) {
      if (!e.inFlight && e.retry.due > at) {
        next = Math.min(next, e.retry.due)
      } else if (!e.inFlight) {
        void trackStart(runOne(id, e))
      }
    }
    setTimer(next)
  }
  return {
    hasPending: (id: string) => entries.has(id),
    cancel: (id: string) => drop(id),
    bindRecovered: (fn: (id: string) => void) => (onRecovered = fn),
    track: (id: string, ev?: Ev) => {
      if (!disposed && ev) {
        entries.get(id)?.inFlight?.abort()
        const retry = retryPolicy.deferRecovery(now())
        entries.set(id, { ev, retry })
        setTimer(retry.due)
      }
    },
    onCommit: (id: string, j: Journal) =>
      (j.queuedMessages.waitingCount() ?? 0) > 0 ? drop(id) : undefined,
    promoteOnReaderSuccess: () => {
      let earliest = Infinity
      for (const e of disposed ? [] : entries.values()) {
        if (!e.inFlight && !e.promoted) {
          e.promoted = true
          e.retry = { ...e.retry, due: Math.min(e.retry.due, now()) }
          earliest = Math.min(earliest, e.retry.due)
        }
      }
      setTimer(earliest)
    },
    dispose: () => {
      disposed = true
      stopRecords?.()
      entries.forEach((e) => e.inFlight?.abort())
      entries.clear()
      setTimer(Infinity, true)
    }
  }
}
