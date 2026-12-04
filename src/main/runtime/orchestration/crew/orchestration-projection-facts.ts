import type { OrchestrationDb } from '../db/orchestration-db'
import { paneKeyMatchSuffix } from '../db/pane-key-match'
import {
  readWorkerAttentionInputs,
  projectWorkerAttentionInput
} from '../db/worker-terminal/worker-terminal-attention-query'
import {
  installProjectionInvalidations,
  projectionDirtyKeys,
  trackProjectionKey
} from './orchestration-projection-invalidations'
import { acknowledgeProjectionDebt, readProjectionDebt } from './orchestration-projection-debt'
import { PresentationDispatchIndex } from './presentation-dispatch-index'
import {
  isRecentPresentationDispatch,
  readActivePresentationDispatches,
  readPresentationCompletions,
  type PresentationDispatchCandidate
} from '../db/dispatch-context/presentation-completion-source'
import { orchestrationDbFile } from '../db/reader-worker/orchestration-reader-client'
import { readFilePresentationCompletions } from '../db/reader-worker/presentation-completion-read'

const COMPLETION_REFRESH_DELAY_MS = 1_000
const COMPLETION_RETRY_DELAYS_MS = [1_000, 4_000, 16_000]
const COMPLETION_RETRY_COOLDOWN_MS = 5 * 60_000
const COMPLETION_QUEUE_DEADLINE_MS = 12_000

type CompletionRead = { version: unknown; zone: string; now: number }
type PendingRead = CompletionRead & { keys: Set<string>; replayOverflow: boolean; capacity: number }
type CompletionSnapshot = PendingRead & {
  rows: PresentationDispatchCandidate[]
  fingerprint: string
}

const timeZone = () => `${process.env.TZ ?? ''}|${Intl.DateTimeFormat().resolvedOptions().timeZone}`
type Fact = { value: unknown; dependencies: readonly string[]; owners: Set<string> }
const sources = new WeakMap<OrchestrationDb, OrchestrationProjectionFacts>()
const views = new WeakMap<OrchestrationDb, OrchestrationProjectionFacts>()

/** The connection owns persisted facts; every presentation still reads live identities and time. */
export class OrchestrationProjectionFacts {
  readonly view: OrchestrationDb
  private readonly candidates: PresentationDispatchIndex
  private readonly facts = new Map<string, Fact>()
  private readonly dependencies = new Map<string, Set<string>>()
  private readonly owned = new Map<string, Set<string>>()
  private owner: string | undefined
  private version: unknown
  private zone: string | undefined
  private readonly readerLifetime: AbortController | undefined
  private tracking = false
  private completionDirty = false
  private pending: PendingRead | undefined
  private ready: CompletionSnapshot | undefined
  private lastCompleted: CompletionRead | undefined
  private retryAfter = -Infinity
  private failures = 0
  private scheduledRead: ReturnType<typeof setTimeout> | undefined
  private stopWatchingTransaction: (() => void) | undefined
  private completionFingerprint: string | undefined = ''
  completionRevision = 0
  private cold = true
  private previousNow = -Infinity
  /** Counts refreshes that consumed a change, so a reader sees one another reader drained. */
  changes = 0

  constructor(
    private readonly db: OrchestrationDb,
    private readonly transient = false
  ) {
    this.candidates = new PresentationDispatchIndex(
      db,
      (owner, key, dependencies, read) =>
        this.withDispatch(owner, () => this.memo(key, dependencies, read)),
      (id) => this.release(id)
    )
    if (!transient && orchestrationDbFile(db)) {
      const lifetime = new AbortController()
      this.readerLifetime = lifetime
      db.onClose(() => {
        this.ready = this.lastCompleted = undefined
        clearTimeout(this.scheduledRead)
        this.stopWatchingTransaction?.()
        lifetime.abort()
      })
    }
    // This facade is used only by projection readers; mutations and admission retain the real DB.
    this.view = Object.create(db, {
      getActiveDispatchForTerminal: {
        value: (handle: string, pane?: string) => this.candidates.activeFor(handle, pane)
      },
      getLatestDispatchForTerminal: { value: (handle: string) => this.candidates.latest(handle) },
      getTask: {
        value: (id: string, run?: string) =>
          this.memo(
            `task:${id}:${run ?? ''}`,
            [`task:${id}`],
            () => (run === undefined ? db.getTask(id) : db.getTask(id, run)),
            (task) =>
              task?.created_by_terminal_handle ? [`handle:${task.created_by_terminal_handle}`] : []
          )
      },
      getRun: { value: (id: string) => this.memo(`run:${id}`, [`run:${id}`], () => db.getRun(id)) },
      runsBoundToPane: {
        value: (pane: string) =>
          this.memo(`bound:${pane}`, [`bound:${paneKeyMatchSuffix(pane)}`], () =>
            db.runsBoundToPane(pane)
          )
      },
      getActiveCoordinatorRun: {
        value: () => this.memo('legacy', ['legacy'], () => db.getActiveCoordinatorRun())
      },
      getWorkerTerminalResourceByHandle: {
        value: (handle: string) =>
          this.memo(`resource-handle:${handle}`, [`resource-handle:${handle}`], () =>
            db.getWorkerTerminalResourceByHandle(handle)
          )
      },
      getWorkerTerminalResourceByProcessIncarnation: {
        value: (process: string) =>
          this.memo(`resource-process:${process}`, [`resource-process:${process}`], () =>
            db.getWorkerTerminalResourceByProcessIncarnation(process)
          )
      },
      hasRecordedStructuredWorkerSession: {
        value: (session: string, process: string) =>
          this.memo(`recorded:${session}:${process}`, [`session:${session}`], () =>
            db.hasRecordedStructuredWorkerSession(session, process)
          )
      },
      getWorkerAttentionFactsForDispatches: {
        value: (ids: readonly string[], now: number) => this.attention(ids, now)
      },
      getWorkerAttentionFacts: {
        value: (id: string, now: number) => {
          const result = this.attention([id], now).get(id)
          if (!result) {
            throw new Error(`Dispatch ${id} was not found.`)
          }
          return result
        }
      },
      listSessionDispatchesForPresentation: {
        value: (now: number, sessions?: readonly string[]) =>
          this.candidates.sessions(now, sessions)
      }
    })
    views.set(this.view, this)
  }

  private ensureTracking(): void {
    if (!this.tracking) {
      installProjectionInvalidations(this.db)
      this.tracking = true
    }
  }

  refresh(now: number): void {
    this.ensureTracking()
    const raw = this.db.db
    raw.exec('SAVEPOINT orchestration_projection_refresh')
    try {
      this.refreshSnapshot(now)
      raw.exec('RELEASE orchestration_projection_refresh')
    } catch (error) {
      raw.exec('ROLLBACK TO orchestration_projection_refresh')
      raw.exec('RELEASE orchestration_projection_refresh')
      this.cold = true
      throw error
    }
  }

  insideTransaction(now: number): OrchestrationProjectionFacts {
    const transient = this.transient ? this : new OrchestrationProjectionFacts(this.db, true)
    if (this.readerLifetime) {
      const version = this.db.db.pragma('data_version', { simple: true })
      const published = this.ready ?? this.lastCompleted
      if (
        !published ||
        published.version !== version ||
        published.zone !== timeZone() ||
        now < published.now
      ) {
        this.completionDirty = true
        this.scheduleCompletionRead(now)
      }
      const rows = this.ready?.rows ?? [...this.candidates.rows()]
      transient.candidates.seed(
        rows.filter((row) => isRecentPresentationDispatch(row, now)),
        now
      )
      if (this.tracking) {
        transient.candidates.refresh(now, projectionDirtyKeys(this.db))
      }
    } else {
      transient.candidates.seed(readPresentationCompletions(this.db, now).rows, now)
    }
    transient.candidates.replaceActive(readActivePresentationDispatches(this.db), now)
    return transient
  }

  private refreshSnapshot(now: number): void {
    const { version, queued, rebuild } = readProjectionDebt(this.db)
    const zone = timeZone()
    const cold = this.cold
    const changed =
      this.cold ||
      rebuild ||
      version !== this.version ||
      zone !== this.zone ||
      now < this.previousNow
    const dirty = queued ? projectionDirtyKeys(this.db) : []
    const previousSize = this.candidates.size
    const pending = this.pending ?? this.ready
    if (pending) {
      // Record keyed writes before retiring the live projection's debt. Overflow needs a second
      // snapshot, but the successful read still advances presentation while that read is pending.
      pending.replayOverflow ||= rebuild
      for (const key of dirty) {
        if (!pending.replayOverflow && key.startsWith('candidate:')) {
          pending.keys.add(key)
          pending.replayOverflow = pending.keys.size > pending.capacity
        }
      }
    }
    const ready = this.ready
    this.ready = undefined
    const usable = ready && ready.zone === zone && ready.now <= now
    if (changed || usable) {
      this.clearFacts()
    } else {
      this.releaseDirtyFacts(dirty)
    }
    if (usable) {
      this.candidates.clear()
      this.candidates.seed(ready.rows, now)
      this.lastCompleted = { version: ready.version, now: ready.now, zone: ready.zone }
      this.completionFingerprint = ready.replayOverflow ? undefined : ready.fingerprint
    } else if (changed && !this.readerLifetime) {
      this.candidates.clear()
      this.candidates.seed(readPresentationCompletions(this.db, now).rows, now)
    }
    if (changed || usable) {
      this.candidates.replaceActive(readActivePresentationDispatches(this.db), now)
    }
    this.candidates.refresh(now, usable ? new Set([...ready.keys, ...dirty]) : dirty)
    if (changed || usable || dirty.length > 0 || this.candidates.size !== previousSize) {
      acknowledgeProjectionDebt(this.db, this.candidates.size)
    }
    this.changes += changed || usable || dirty.length > 0 ? 1 : 0
    this.cold = false
    this.version = version
    this.zone = zone
    this.previousNow = now
    if (this.readerLifetime) {
      const completed = this.lastCompleted
      this.completionDirty =
        (!usable && (this.completionDirty || cold)) ||
        !completed ||
        completed.version !== version ||
        completed.zone !== zone ||
        now < completed.now ||
        rebuild ||
        Boolean(usable && ready.replayOverflow)
      if (this.completionDirty) {
        if (ready) {
          this.retryAfter = performance.now() + COMPLETION_REFRESH_DELAY_MS
        }
        this.requestCompletionRead({ version, zone, now })
      }
    }
  }

  private releaseDirtyFacts(dirty: readonly string[]): void {
    const affected = new Set<string>()
    for (const key of dirty) {
      for (const factKey of this.dependencies.get(key) ?? []) {
        for (const owner of this.facts.get(factKey)?.owners ?? []) {
          affected.add(owner)
        }
      }
    }
    for (const owner of affected) {
      this.release(owner)
    }
  }

  private scheduleCompletionRead(now: number, retry = false): void {
    if (this.pending || this.scheduledRead || this.stopWatchingTransaction) {
      return
    }
    const delay = Math.max(0, Math.ceil(this.retryAfter - performance.now()))
    if (this.failures && !retry && delay > 0) {
      return
    }
    this.scheduledRead = setTimeout(() => {
      this.scheduledRead = undefined
      if (this.readerLifetime?.signal.aborted || !this.completionDirty) {
        return
      }
      try {
        if (this.db.db.isTransaction) {
          this.waitForWriter(now, retry)
          return
        }
        this.ensureTracking()
        const { version } = readProjectionDebt(this.db)
        this.requestCompletionRead({ version, zone: timeZone(), now }, retry)
      } catch {
        this.retryCompletionRead(now)
      }
    }, delay)
    this.scheduledRead.unref?.()
  }

  private waitForWriter(now: number, retry: boolean): void {
    const resume = () => {
      this.stopWatchingTransaction?.()
      this.stopWatchingTransaction = undefined
      clearTimeout(this.scheduledRead)
      this.scheduledRead = undefined
      if (!this.readerLifetime?.signal.aborted && this.completionDirty) {
        this.scheduleCompletionRead(now, retry)
      }
    }
    this.stopWatchingTransaction = this.db.db.onTransactionEnd(resume)
    this.scheduledRead = setTimeout(() => {
      this.scheduledRead = undefined
      if (!this.db.db.isTransaction) {
        resume()
      }
      // A long transaction retains its one-shot commit wake after the sweep.
    }, COMPLETION_QUEUE_DEADLINE_MS)
    this.scheduledRead.unref?.()
  }

  private requestCompletionRead(read: CompletionRead, retry = false): void {
    const lifetime = this.readerLifetime?.signal
    if (
      !lifetime ||
      lifetime.aborted ||
      this.pending ||
      this.scheduledRead ||
      this.stopWatchingTransaction
    ) {
      return
    }
    if (performance.now() < this.retryAfter) {
      this.completionDirty = true
      this.scheduleCompletionRead(read.now, retry)
      return
    }
    const pending = {
      ...read,
      keys: new Set<string>(),
      replayOverflow: false,
      capacity: Math.max(64, this.candidates.size)
    }
    this.pending = pending
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(COMPLETION_QUEUE_DEADLINE_MS)])
    void readFilePresentationCompletions(this.db, read.now, signal).then(
      ({ rows, fingerprint }) => {
        this.pending = undefined
        if (lifetime.aborted) {
          return
        }
        this.failures = 0
        this.retryAfter = -Infinity
        const previousFingerprint = this.ready?.fingerprint ?? this.completionFingerprint
        this.ready = { ...pending, rows, fingerprint }
        this.changes++
        if (previousFingerprint !== fingerprint || pending.replayOverflow) {
          this.completionRevision++
          this.db.presentationCompletionsChanged?.()
          this.db.crewChanges.notify(new Set(['presentation-completions']))
        }
      },
      () => {
        this.pending = undefined
        if (!lifetime.aborted) {
          this.retryCompletionRead(read.now)
        }
      }
    )
  }

  private retryCompletionRead(now: number): void {
    this.completionDirty = true
    const delay = COMPLETION_RETRY_DELAYS_MS[this.failures]
    this.failures = Math.min(this.failures + 1, COMPLETION_RETRY_DELAYS_MS.length)
    this.retryAfter = performance.now() + (delay ?? COMPLETION_RETRY_COOLDOWN_MS)
    if (delay !== undefined) {
      this.scheduleCompletionRead(now, true)
    }
  }

  /** Unread commits or a worker result the next projection will consume. */
  hasUnreadChanges(): boolean {
    if (!this.tracking) {
      return true
    }
    const debt = readProjectionDebt(this.db)
    return (
      this.cold ||
      Boolean(this.ready) ||
      debt.queued ||
      debt.rebuild ||
      debt.version !== this.version ||
      (this.completionDirty &&
        !this.pending &&
        !this.scheduledRead &&
        !this.stopWatchingTransaction &&
        performance.now() >= this.retryAfter)
    )
  }

  rows(): ReturnType<PresentationDispatchIndex['rows']> {
    return this.candidates.rows()
  }

  withDispatch<T>(id: string, read: () => T): T {
    const previous = this.owner
    this.owner = id
    try {
      return read()
    } finally {
      this.owner = previous
    }
  }

  private attention(ids: readonly string[], now: number) {
    const missing = ids.filter((id) => !this.facts.has(`attention:${id}`))
    if (missing.length) {
      for (const [id, input] of readWorkerAttentionInputs(this.db, missing)) {
        this.withDispatch(id, () =>
          this.memo(`attention:${id}`, [`dispatch:${id}`, `task:${input.row.task_id}`], () => input)
        )
      }
    }
    return new Map(
      ids.flatMap((id) => {
        const fact = this.facts.get(`attention:${id}`)
        return fact
          ? [
              [
                id,
                projectWorkerAttentionInput(
                  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attention entries are populated only from readWorkerAttentionInputs above.
                  fact.value as Parameters<typeof projectWorkerAttentionInput>[0],
                  now
                )
              ] as const
            ]
          : []
      })
    )
  }

  private memo<T>(
    key: string,
    dependencies: readonly string[],
    read: () => T,
    valueDependencies?: (value: T) => readonly string[]
  ): T {
    let fact = this.facts.get(key)
    if (!this.owner || !this.candidates.has(this.owner)) {
      return read()
    }
    if (!fact) {
      const value = read()
      dependencies = [...dependencies, ...(valueDependencies?.(value) ?? [])]
      fact = { value, dependencies, owners: new Set() }
      this.facts.set(key, fact)
      for (const dependency of dependencies) {
        const keys = this.dependencies.get(dependency) ?? new Set()
        if (keys.size === 0 && !this.transient) {
          trackProjectionKey(this.db, dependency, true)
        }
        keys.add(key)
        this.dependencies.set(dependency, keys)
      }
    }
    fact.owners.add(this.owner)
    const keys = this.owned.get(this.owner) ?? new Set()
    keys.add(key)
    this.owned.set(this.owner, keys)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each concrete domain key is written by one typed read function.
    return fact.value as T
  }

  private forget(key: string): void {
    const fact = this.facts.get(key)
    if (!fact) {
      return
    }
    for (const owner of fact.owners) {
      this.owned.get(owner)?.delete(key)
    }
    for (const dependency of fact.dependencies) {
      const keys = this.dependencies.get(dependency)
      keys?.delete(key)
      if (keys?.size === 0) {
        this.dependencies.delete(dependency)
        if (!this.transient) {
          trackProjectionKey(this.db, dependency, false)
        }
      }
    }
    this.facts.delete(key)
  }

  private release(id: string): void {
    for (const key of this.owned.get(id) ?? []) {
      const fact = this.facts.get(key)
      fact?.owners.delete(id)
      if (fact?.owners.size === 0) {
        this.forget(key)
      }
    }
    this.owned.delete(id)
  }

  private clearFacts(): void {
    if (!this.transient) {
      // Rollback can restore SQL memberships after a failed refresh cleared the JS owners.
      this.db.db.prepare('DELETE FROM temp.orchestration_projection_tracked').run()
    }
    this.facts.clear()
    this.dependencies.clear()
    this.owned.clear()
  }
}

export function orchestrationProjectionFacts(
  db: OrchestrationDb,
  now = Date.now()
): OrchestrationProjectionFacts | undefined {
  const view = views.get(db)
  if (view) {
    return view
  }
  const inTransaction = db.db.isTransaction
  let source = sources.get(db)
  if (!source) {
    // An uncached probe also sees raw/local and external inserts after an empty read.
    if (!db.db.prepare('SELECT 1 FROM dispatch_contexts LIMIT 1').get()) {
      return undefined
    }
    if (inTransaction && !orchestrationDbFile(db)) {
      return new OrchestrationProjectionFacts(db, true).insideTransaction(now)
    }
    source = new OrchestrationProjectionFacts(db)
    sources.set(db, source)
  }
  if (inTransaction) {
    return source.insideTransaction(now)
  }
  source.refresh(now)
  return source
}

export function presentationCompletionRevision(db: OrchestrationDb): number {
  return sources.get(db)?.completionRevision ?? 0
}

/** One cheap read: whether the projection's persisted facts moved since the caller saw `generation`. */
export function orchestrationProjectionStaleness(db: OrchestrationDb): {
  generation: number
  pending: boolean
} {
  const source = sources.get(db)
  const generation = source?.changes ?? -1
  if (db.db.isTransaction) {
    return { generation, pending: true }
  }
  const pending = source
    ? source.hasUnreadChanges()
    : db.db.prepare('SELECT 1 FROM dispatch_contexts LIMIT 1').get() !== undefined
  return { generation, pending }
}
