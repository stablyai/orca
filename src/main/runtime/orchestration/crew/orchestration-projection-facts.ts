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
  readActivePresentationDispatches,
  readPresentationCompletions,
  type PresentationDispatchCandidate
} from '../db/dispatch-context/presentation-completion-source'
import {
  orchestrationDbFile,
  orchestrationReader
} from '../db/reader-worker/orchestration-reader-client'

const COMPLETION_RETRY_MS = 1_000
const COMPLETION_QUEUE_DEADLINE_MS = 12_000

type CompletionRead = {
  version: unknown
  revision: unknown
  acknowledgedRevision: unknown
  zone: string
  now: number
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
  private acknowledgedRevision: unknown
  private zone: string | undefined
  private readonly readerLifetime: AbortController | undefined
  private reading = false
  private activeSeeded = false
  private ready: (CompletionRead & { rows: PresentationDispatchCandidate[] }) | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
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
    if (!transient) {
      installProjectionInvalidations(db)
      if (orchestrationDbFile(db)) {
        const lifetime = new AbortController()
        this.readerLifetime = lifetime
        db.onClose(() => {
          clearTimeout(this.retry)
          this.ready = undefined
          lifetime.abort()
        })
      }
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

  refresh(now: number): void {
    if (this.transient) {
      this.candidates.seed(readActivePresentationDispatches(this.db), now)
      this.candidates.seed(readPresentationCompletions(this.db, now), now)
      return
    }
    const raw = this.db.db
    raw.exec('SAVEPOINT orchestration_projection_refresh')
    try {
      this.refreshSnapshot(now)
      raw.exec('RELEASE orchestration_projection_refresh')
    } catch (error) {
      raw.exec('ROLLBACK TO orchestration_projection_refresh')
      raw.exec('RELEASE orchestration_projection_refresh')
      // A retry discards partial indexes before consuming the still-unacknowledged obligation.
      this.cold = true
      this.activeSeeded = false
      throw error
    }
  }

  private refreshSnapshot(now: number): void {
    const { version, revision, queued, rebuild } = readProjectionDebt(this.db)
    const ready = this.ready
    this.ready = undefined
    const zone = timeZone()
    const cold =
      this.cold ||
      version !== this.version ||
      zone !== this.zone ||
      now < this.previousNow ||
      rebuild
    const previousSize = this.candidates.size
    let dirty: string[] = []
    if (cold) {
      // Replay local commits when their keys are still tracked. Another connection or an overflow
      // can change rows without leaving enough keys to repair a worker snapshot.
      const replay = ready && ready.revision !== revision
      if (
        this.readerLifetime &&
        (!ready ||
          ready.version !== version ||
          (replay && (rebuild || ready.acknowledgedRevision !== this.acknowledgedRevision)) ||
          ready.zone !== zone ||
          now < ready.now)
      ) {
        if (!this.activeSeeded) {
          this.reset()
          this.candidates.seed(readActivePresentationDispatches(this.db), now)
          this.activeSeeded = true
        }
        if (ready) {
          this.scheduleCompletionRetry()
        } else {
          this.requestCompletionRead(
            { version, revision, acknowledgedRevision: this.acknowledgedRevision, zone, now },
            this.readerLifetime.signal
          )
        }
        this.candidates.refresh(now, [])
        return
      }
      this.reset()
      this.candidates.seed(readActivePresentationDispatches(this.db), now)
      this.candidates.seed(ready?.rows ?? readPresentationCompletions(this.db, now), now)
      this.activeSeeded = true
      if (replay) {
        dirty = projectionDirtyKeys(this.db)
      }
    } else if (queued) {
      dirty = projectionDirtyKeys(this.db)
      this.releaseDirtyFacts(dirty)
    }
    this.candidates.refresh(now, dirty)
    if (cold || dirty.length > 0 || this.candidates.size !== previousSize) {
      acknowledgeProjectionDebt(this.db, this.candidates.size)
      this.acknowledgedRevision = revision
    }
    this.changes += cold || dirty.length > 0 ? 1 : 0
    this.cold = false
    this.version = version
    this.zone = zone
    this.previousNow = now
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

  private requestCompletionRead(read: CompletionRead, lifetime: AbortSignal): void {
    if (this.reading || this.retry || lifetime.aborted) {
      return
    }
    this.reading = true
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(COMPLETION_QUEUE_DEADLINE_MS)])
    void orchestrationReader()
      .read(this.db, 'presentationCompletions', { now: read.now }, signal)
      .then(
        (rows) => {
          this.reading = false
          if (!lifetime.aborted) {
            this.ready = { ...read, rows }
            this.changes++
            this.db.crewChanges.notify()
          }
        },
        () => {
          this.reading = false
          if (!lifetime.aborted) {
            this.scheduleCompletionRetry()
          }
        }
      )
  }

  private scheduleCompletionRetry(): void {
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.db.crewChanges.notify()
    }, COMPLETION_RETRY_MS)
    this.retry.unref?.()
  }

  /** Unread invalidations, or another connection's commit, that the next refresh would consume. */
  hasUnreadChanges(): boolean {
    if (this.reading || this.retry) {
      return false
    }
    const debt = readProjectionDebt(this.db)
    return this.cold || debt.queued || debt.rebuild || debt.version !== this.version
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

  private reset(): void {
    if (!this.transient) {
      // Rollback can restore SQL memberships after a failed refresh cleared the JS owners.
      this.db.db.prepare('DELETE FROM temp.orchestration_projection_tracked').run()
    }
    this.facts.clear()
    this.dependencies.clear()
    this.candidates.clear()
    this.owned.clear()
    this.cold = true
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
  let source = sources.get(db)
  if (db.db.isTransaction) {
    if (orchestrationDbFile(db)) {
      return source
    }
    source = undefined
  }
  if (!source) {
    // An uncached probe also sees raw/local and external inserts after an empty read.
    if (!db.db.prepare('SELECT 1 FROM dispatch_contexts LIMIT 1').get()) {
      return undefined
    }
    source = new OrchestrationProjectionFacts(db, db.db.isTransaction)
    if (!db.db.isTransaction) {
      sources.set(db, source)
    }
  }
  source.refresh(now)
  return source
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
