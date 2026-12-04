import type { OrchestrationDb } from '../db/orchestration-db'
import { paneKeyMatchSuffix } from '../db/pane-key-match'
import {
  readWorkerAttentionInputs,
  projectWorkerAttentionInput
} from '../db/worker-terminal/worker-terminal-attention-query'
import {
  installProjectionInvalidations,
  projectionDirtyKeys
} from './orchestration-projection-invalidations'
import { acknowledgeProjectionDebt, readProjectionDebt } from './orchestration-projection-debt'
import { PresentationDispatchIndex } from './presentation-dispatch-index'
import {
  isRecentPresentationDispatch,
  readActivePresentationDispatches,
  readPresentationCompletions
} from '../db/dispatch-context/presentation-completion-source'
import { orchestrationDbFile } from '../db/reader-worker/orchestration-reader-client'
import {
  PresentationCompletionReader,
  presentationTimeZone
} from './presentation-completion-reader'
import { OrchestrationDispatchFactCache } from './orchestration-dispatch-fact-cache'

const sources = new WeakMap<OrchestrationDb, OrchestrationProjectionFacts>()
const views = new WeakMap<OrchestrationDb, OrchestrationProjectionFacts>()

/** The connection owns persisted facts; every presentation still reads live identities and time. */
export class OrchestrationProjectionFacts {
  readonly view: OrchestrationDb
  private readonly candidates: PresentationDispatchIndex
  private readonly factCache: OrchestrationDispatchFactCache
  private version: unknown
  private zone: string | undefined
  private readonly reader: PresentationCompletionReader | undefined
  private tracking = false
  private cold = true
  private previousNow = -Infinity
  /** Counts refreshes that consumed a change, so a reader sees one another reader drained. */
  changes = 0

  constructor(
    private readonly db: OrchestrationDb,
    private readonly transient = false
  ) {
    this.factCache = new OrchestrationDispatchFactCache(db, transient, (id) =>
      this.candidates.has(id)
    )
    this.candidates = new PresentationDispatchIndex(
      db,
      (owner, key, dependencies, read) =>
        this.factCache.withDispatch(owner, () => this.factCache.memo(key, dependencies, read)),
      (id) => this.factCache.release(id)
    )
    if (!transient && orchestrationDbFile(db)) {
      this.reader = new PresentationCompletionReader(
        db,
        this.candidates,
        () => this.ensureTracking(),
        () => this.changes++
      )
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
    if (this.reader) {
      const rows = this.reader.rowsDuringTransaction(now)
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
    const zone = presentationTimeZone()
    const cold = this.cold
    const changed =
      this.cold ||
      rebuild ||
      version !== this.version ||
      zone !== this.zone ||
      now < this.previousNow
    const dirty = queued ? projectionDirtyKeys(this.db) : []
    const previousSize = this.candidates.size
    const ready = this.reader?.takeSnapshot(rebuild, dirty)
    const usable = ready?.zone === zone && ready.now <= now
    if (changed || usable) {
      this.factCache.clear()
    } else {
      this.factCache.releaseDirty(dirty)
    }
    if (usable) {
      this.candidates.clear()
      this.candidates.seed(ready.rows, now)
      this.reader?.recordInstalled(ready)
    } else if (changed && !this.reader) {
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
    this.reader?.refresh(version, zone, now, cold, rebuild, ready, usable)
  }

  get completionRevision(): number {
    return this.reader?.revision ?? 0
  }

  /** Unread commits or a worker result the next projection will consume. */
  hasUnreadChanges(): boolean {
    if (!this.tracking) {
      return true
    }
    const debt = readProjectionDebt(this.db)
    return (
      this.cold ||
      debt.queued ||
      debt.rebuild ||
      debt.version !== this.version ||
      Boolean(this.reader?.hasUnreadChanges())
    )
  }

  rows(): ReturnType<PresentationDispatchIndex['rows']> {
    return this.candidates.rows()
  }

  withDispatch<T>(id: string, read: () => T): T {
    return this.factCache.withDispatch(id, read)
  }

  private attention(ids: readonly string[], now: number) {
    const missing = ids.filter((id) => !this.factCache.get(`attention:${id}`))
    if (missing.length) {
      for (const [id, input] of readWorkerAttentionInputs(this.db, missing)) {
        this.withDispatch(id, () =>
          this.memo(`attention:${id}`, [`dispatch:${id}`, `task:${input.row.task_id}`], () => input)
        )
      }
    }
    return new Map(
      ids.flatMap((id) => {
        const fact = this.factCache.get(`attention:${id}`)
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
    return this.factCache.memo(key, dependencies, read, valueDependencies)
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
