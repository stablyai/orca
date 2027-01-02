import { MAX_TIMER_DELAY_MS } from '#shared/concurrency/timer-delay'
import type { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock, workerDockSession, type WorkerDockReadOptions } from './worker-dock-read'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import type { WorkerDockElsewhereActivitySource } from './worker-dock-elsewhere-activity'
import { workerDockElsewhereSignature, type WorkerDockElsewhereRead } from './worker-dock-elsewhere'
import {
  createWorkerDockStreamWatch,
  watchesElsewhere,
  type WorkerDockActivityWatch
} from './worker-dock-stream-watch'

type Producer = {
  listeners: Map<(value: WorkerDockSnapshot) => void, boolean>
  snapshot: WorkerDockSnapshot
  detailed: boolean
  upgrade: () => void
  close: () => void
}
type TimerSlot = 'expiry' | 'elsewhere' | 'aging' | 'retry'
const producers = new WeakMap<OrchestrationDb, Map<string, Producer>>()

const MAX_RETRY_MS = 1000

function committedRevision(db: OrchestrationDb): number {
  const row = db.db.prepare('SELECT revision FROM worker_dock_revision WHERE id = 1').get()
  return typeof row?.revision === 'number' ? row.revision : 0
}

function removeProducer(
  sources: Map<string, Producer> | undefined,
  key: string,
  held: Producer
): void {
  if (sources?.get(key) === held) {
    sources.delete(key)
  }
}

function disposeListener(
  sources: Map<string, Producer>,
  key: string,
  held: Producer,
  emit: (value: WorkerDockSnapshot) => void
): void {
  if (!held.listeners.delete(emit)) {
    return
  }
  if (!held.listeners.size) {
    held.close()
    removeProducer(sources, key, held)
  } else if (held.detailed && ![...held.listeners.values()].some(Boolean)) {
    held.detailed = false
    held.snapshot = { ...held.snapshot, rows: [] }
  }
}

/** Visible source consumers share one read; folded consumers request no row details. */
export function subscribeWorkerDock(
  db: OrchestrationDb,
  party: string,
  emit: (value: WorkerDockSnapshot) => void,
  activity?: WorkerDockActivityWatch,
  includeRows = true,
  currentOnly = false,
  elsewhereActivity?: WorkerDockElsewhereActivitySource
): () => void {
  const source = workerDockSession(party)
  const key = currentOnly ? `current:${party}` : party
  let sources = producers.get(db)
  if (!sources) {
    sources = new Map()
    producers.set(db, sources)
  }
  let producer = sources.get(key)
  if (!producer) {
    const timers: Partial<Record<TimerSlot, ReturnType<typeof setTimeout>>> = {}
    let unwatchDb: (() => void) | undefined
    let unwatchClose: (() => void) | undefined
    let elsewhere: WorkerDockElsewhereRead | undefined
    let elsewhereDirty = false
    let globalDirty = false
    let closed = false
    let baseline = 0
    let activityChanged = false
    let seen = 0
    let queued = false
    let retryDelay = 0
    let held: Producer
    const clearSlot = (slot: TimerSlot) => {
      clearTimeout(timers[slot])
      timers[slot] = undefined
    }
    const armTimer = (slot: TimerSlot, delayMs: number, fn: () => void) => {
      clearSlot(slot)
      if (!closed) {
        const timer = setTimeout(() => {
          timers[slot] = undefined
          if (!closed) {
            fn()
          }
        }, delayMs)
        timer.unref?.()
        timers[slot] = timer
      }
    }
    const wakeActivity = () => {
      activityChanged = true
      schedule()
    }
    const wakeElsewhere = () => {
      elsewhereDirty = true
      schedule()
    }
    const watch = createWorkerDockStreamWatch({
      activity,
      elsewhereActivity,
      onActivity: wakeActivity,
      onElsewhere: wakeElsewhere,
      currentElsewhere: () => elsewhere
    })
    const close = () => {
      if (closed) {
        return
      }
      closed = true
      ;(['expiry', 'elsewhere', 'aging', 'retry'] as const).forEach(clearSlot)
      unwatchClose?.()
      unwatchDb?.()
      unwatchClose = unwatchDb = undefined
      watch.close()
    }
    const refreshDeadline = (
      slot: TimerSlot,
      runRefresh: (() => number | null) | undefined,
      onExpire: () => void
    ) => {
      clearSlot(slot)
      const deadline = closed ? null : runRefresh?.()
      if (deadline) {
        armTimer(slot, Math.max(1, deadline - Date.now() + 1), onExpire)
      }
    }
    const refresh = () => refreshDeadline('expiry', activity?.refresh, wakeActivity)
    const readOptions: WorkerDockReadOptions = {
      refreshElsewhere: elsewhereActivity
        ? (ready) =>
            refreshDeadline('elsewhere', () => elsewhereActivity.refresh(ready), wakeElsewhere)
        : undefined,
      onElsewhere: (read) => {
        elsewhere = read
      }
    }
    const read = (rows: boolean) => {
      // Read with no transaction open, so the baseline is committed data.
      baseline = committedRevision(db)
      return readWorkerDock(
        db,
        { party, direction: 'around', includeRows: rows, currentOnly },
        readOptions
      )
    }
    const publish = () => {
      for (const listener of Array.from(held.listeners.keys())) {
        const rows = closed ? undefined : held.listeners.get(listener)
        if (rows === undefined) {
          continue
        }
        try {
          listener(rows ? held.snapshot : { ...held.snapshot, rows: [] })
        } catch (error) {
          console.warn('[orchestration] a worker dock stream listener threw', error)
        }
      }
    }
    // Schedule the nearest expiry so idle sources need no periodic reads.
    function armAging(snapshot: WorkerDockSnapshot = held.snapshot) {
      clearSlot('aging')
      if (snapshot.nextExpiry !== undefined) {
        const delay = Math.min(MAX_TIMER_DELAY_MS, snapshot.nextExpiry - Date.now())
        armTimer('aging', Math.max(1, delay), () => {
          db.workerDockSources.invalidate(source, false)
          schedule()
        })
      }
    }
    function schedule() {
      if (!closed && !queued && timers.retry === undefined) {
        queued = true
        queueMicrotask(run)
      }
    }
    function run() {
      queued = false
      // A timer that outlived the database or last subscriber must not touch it.
      if (closed || !held.listeners.size) {
        return
      }
      try {
        // Never read inside a transaction: it may roll back. One unref'd timer, at most once a second.
        if (db.db.isTransaction) {
          retryDelay = Math.min(MAX_RETRY_MS, Math.max(1, retryDelay * 2))
          armTimer('retry', retryDelay, run)
          return
        }
        retryDelay = 0
        if (activityChanged) {
          activityChanged = false
          refresh()
        }
        const version = db.workerDockSources.version(source)
        let full = version !== seen || elsewhereDirty || Boolean(held.snapshot.unavailable)
        if (!full && globalDirty) {
          // Some worker changed somewhere: read again only if this chat's Other chats rows did.
          globalDirty = false
          const revision = committedRevision(db)
          if (revision !== baseline) {
            baseline = revision
            full = workerDockElsewhereSignature(db, source) !== (elsewhere?.signature ?? '[]')
          }
        }
        if (!full) {
          return
        }
        elsewhereDirty = false
        globalDirty = false
        const next = read(held.detailed)
        if (closed || !held.listeners.size) {
          return
        }
        seen = version
        armAging(next)
        if (JSON.stringify(next) !== JSON.stringify(held.snapshot)) {
          held.snapshot = next
          publish()
        }
        if (!closed && held.listeners.size) {
          watch.sync(held.snapshot)
        }
      } catch {
        if (closed || !held.listeners.size) {
          return
        }
        armTimer('expiry', 5000, schedule)
        held.snapshot = { ...held.snapshot, unavailable: true }
        publish()
      }
    }
    try {
      baseline = committedRevision(db)
      refresh()
      held = {
        listeners: new Map(),
        detailed: includeRows,
        snapshot: read(includeRows),
        upgrade: () => {
          const next = read(true)
          if (closed) {
            return
          }
          held.snapshot = next
          held.detailed = true
          seen = db.workerDockSources.version(source)
          armAging()
          watch.sync(held.snapshot)
          publish()
        },
        close
      }
      seen = db.workerDockSources.version(source)
      armAging()
      // No SQL here: notices come from inside transactions that may still roll back.
      unwatchDb = db.crewChanges.subscribe((facets) => {
        if (facets.size === 0 && facets.sessionIds && !facets.sessionIds.has(source)) {
          return
        }
        if (closed) {
          return
        }
        if (db.workerDockSources.version(source) !== seen) {
          activityChanged = true
          schedule()
        } else if (watchesElsewhere(held.snapshot)) {
          globalDirty = true
          schedule()
        }
      })
      watch.sync(held.snapshot)
      unwatchClose = db.onClose(() => {
        close()
        removeProducer(producers.get(db), key, held)
      })
      sources.set(key, held)
    } catch (error) {
      close()
      throw error
    }
    producer = held
  }
  const held = producer
  held.listeners.set(emit, includeRows)
  try {
    if (includeRows && !held.detailed) {
      held.upgrade()
    } else {
      emit(includeRows ? held.snapshot : { ...held.snapshot, rows: [] })
    }
  } catch (error) {
    disposeListener(sources, key, held, emit)
    throw error
  }
  return () => disposeListener(sources, key, held, emit)
}
