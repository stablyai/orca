import type { OrchestrationDb } from '../db/orchestration-db'
import {
  readWorkerAttentionInputs,
  projectWorkerAttentionInput
} from '../db/worker-terminal/worker-terminal-attention-query'
import {
  installProjectionInvalidations,
  projectionDirtyKeys,
  trackProjectionKeys
} from './orchestration-projection-invalidations'
import {
  projectionNeedsRebuild,
  acknowledgeProjectionDebt,
  readProjectionDebt
} from './orchestration-projection-debt'
import { OrchestrationProjectionView } from './orchestration-projection-view'
import { PresentationDispatchIndex } from './presentation-dispatch-index'
import { withPresentationCompletionSource } from '../db/dispatch-context/presentation-completion-source'
// One dependency owner per visible snapshot, separate from live dispatch IDs.
const historicalOwner = Symbol('restored-session-lineage')
type FactOwner = string | typeof historicalOwner
type Fact = { value: unknown; dependencies: readonly string[]; owners: Set<FactOwner> }
const sources = new WeakMap<OrchestrationDb, OrchestrationProjectionFacts>()

/** The database, or a projection's view of it. */
export type OrchestrationProjectionSource = OrchestrationDb | OrchestrationProjectionView

/** The connection owns persisted facts; every presentation still reads live identities and time. */
export class OrchestrationProjectionFacts {
  readonly view: OrchestrationProjectionView
  readonly candidates: PresentationDispatchIndex
  private readonly facts = new Map<string, Fact>()
  private readonly dependencies = new Map<string, Set<string>>()
  private readonly owned = new Map<FactOwner, Set<string>>()
  private owner: FactOwner | undefined
  /** Keys a history reread will track together; one write per key costs more than the reads. */
  private untracked: string[] | undefined
  private version: string | undefined
  private revision: number | undefined
  private cold = true
  private previousNow = -Infinity
  /** Counts refreshes that consumed a change, so a reader sees one another reader drained. */
  changes = 0
  /** Counts refreshes that moved a fact the restored lineage was read from. */
  historyChanges = 0

  constructor(
    private readonly orchestration: OrchestrationDb,
    private readonly transient = false
  ) {
    this.candidates = new PresentationDispatchIndex(
      orchestration,
      (owner, key, dependencies, read) =>
        this.withDispatch(owner, () => this.memo(key, dependencies, read)),
      (id) => this.release(id)
    )
    if (!transient) {
      installProjectionInvalidations(orchestration)
    }
    this.view = new OrchestrationProjectionView(this, orchestration)
  }

  refresh(now: number): void {
    try {
      withPresentationCompletionSource(this.orchestration.db, now, ({ version, revision }) => {
        const overflow = !this.transient && projectionNeedsRebuild(this.orchestration)
        const cold =
          this.cold ||
          version !== this.version ||
          revision !== this.revision ||
          now < this.previousNow ||
          overflow
        if (cold) {
          this.reset()
        }
        const previousSize = this.candidates.size
        const dirty = this.transient || cold ? [] : projectionDirtyKeys(this.orchestration)
        this.changes += cold || dirty.length > 0 ? 1 : 0
        const affected = new Set<FactOwner>()
        const stale = new Set<string>()
        for (const key of dirty) {
          for (const factKey of this.dependencies.get(key) ?? []) {
            stale.add(factKey)
            for (const owner of this.facts.get(factKey)?.owners ?? []) {
              affected.add(owner)
            }
          }
        }
        // One past worker's change must not reread every other open chat's history.
        this.historyChanges += affected.delete(historicalOwner) || cold ? 1 : 0
        for (const owner of affected) {
          this.release(owner)
        }
        for (const factKey of stale) {
          this.forget(factKey)
        }
        this.candidates.refresh(now, dirty, cold)
        if (
          !this.transient &&
          (cold || dirty.length > 0 || this.candidates.size !== previousSize)
        ) {
          acknowledgeProjectionDebt(this.orchestration, this.candidates.size)
        }
        this.cold = false
        this.version = version
        this.revision = revision
        this.previousNow = now
      })
    } catch (error) {
      // A retry discards partial indexes before consuming the still-unacknowledged obligation.
      this.cold = true
      throw error
    }
  }

  /** Unread invalidations, or another connection's commit, that the next refresh would consume. */
  hasUnreadChanges(): boolean {
    const debt = readProjectionDebt(this.orchestration)
    return this.cold || debt.queued || debt.version !== this.version
  }

  rows(): ReturnType<PresentationDispatchIndex['rows']> {
    return this.candidates.rows()
  }

  withDispatch<T>(id: string, read: () => T): T {
    return this.withOwner(id, read)
  }

  withHistoricalReads<T>(read: () => T): T {
    return this.withOwner(historicalOwner, read)
  }

  /** Rereads all restored lineage, dropping facts only chats no longer restored had needed. */
  rereadHistory<T>(read: () => T): T {
    const previous = this.owned.get(historicalOwner)
    this.owned.delete(historicalOwner)
    this.untracked = []
    try {
      return this.withHistoricalReads(read)
    } finally {
      const untracked = this.untracked
      this.untracked = undefined
      this.track(untracked, true)
      const current = this.owned.get(historicalOwner)
      for (const key of previous ?? []) {
        if (!current?.has(key)) {
          this.disown(key, historicalOwner)
        }
      }
    }
  }

  private withOwner<T>(id: FactOwner, read: () => T): T {
    const previous = this.owner
    this.owner = id
    try {
      return read()
    } finally {
      this.owner = previous
    }
  }

  /** Attention facts of these Dispatches, reading together those not kept yet. */
  attention(ids: readonly string[], now: number) {
    const missing = ids.filter((id) => !this.facts.has(`attention:${id}`))
    if (missing.length) {
      for (const [id, input] of readWorkerAttentionInputs(this.orchestration, missing)) {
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

  /** Answers a read once per change to what it depends on, while the current Dispatch is presented. */
  memo<T>(
    key: string,
    dependencies: readonly string[],
    read: () => T,
    valueDependencies?: (value: T) => readonly string[]
  ): T {
    let fact = this.facts.get(key)
    if (!this.owner || (this.owner !== historicalOwner && !this.candidates.has(this.owner))) {
      return read()
    }
    if (!fact) {
      const value = read()
      dependencies = [...dependencies, ...(valueDependencies?.(value) ?? [])]
      fact = { value, dependencies, owners: new Set() }
      this.facts.set(key, fact)
      for (const dependency of dependencies) {
        const keys = this.dependencies.get(dependency) ?? new Set()
        if (keys.size === 0) {
          this.track([dependency], true)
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

  has(key: string): boolean {
    return this.facts.has(key)
  }

  private track(keys: readonly string[], retained: boolean): void {
    if (retained && this.untracked) {
      this.untracked.push(...keys)
    } else if (!this.transient && keys.length > 0) {
      trackProjectionKeys(this.orchestration, keys, retained)
    }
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
        this.track([dependency], false)
      }
    }
    this.facts.delete(key)
  }

  private release(id: FactOwner): void {
    for (const key of this.owned.get(id) ?? []) {
      this.disown(key, id)
    }
    this.owned.delete(id)
  }

  private disown(key: string, owner: FactOwner): void {
    const fact = this.facts.get(key)
    fact?.owners.delete(owner)
    if (fact?.owners.size === 0) {
      this.forget(key)
    }
  }

  private reset(): void {
    if (!this.transient) {
      // Rollback can restore SQL memberships after a failed refresh cleared the JS owners.
      this.orchestration.db.prepare('DELETE FROM temp.orchestration_projection_tracked').run()
    }
    this.facts.clear()
    this.dependencies.clear()
    this.candidates.clear()
    this.owned.clear()
    this.cold = true
  }
}

export function orchestrationProjectionFacts(
  db: OrchestrationProjectionSource,
  now = Date.now()
): OrchestrationProjectionFacts | undefined {
  if (db instanceof OrchestrationProjectionView) {
    return db.facts
  }
  let source = db.db.isTransaction ? undefined : sources.get(db)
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
