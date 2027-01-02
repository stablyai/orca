import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import type { BotWorkWorker } from '../work/bot-work-types'
import { workspaceReader, type BotWorkRuntime } from '../work/bot-work-runtime'
import type { LinkedWorkerStates, LinkedWorkerState } from './bot-items-linked-worker-states'

export const OWNER_DETAIL_DEADLINE_MS = 4_000
const OWNER_DETAIL_PR_CONCURRENCY = 8
const MAX_STALE_RETRIES = 2
const STALE_RETRY_BUDGET_MS = 2_000

export type WorkerRead = LinkedWorkerState & { pr: BotItemPullRequest | null }

export type ReadLinkedWorkersOptions = {
  pullRequests?: boolean
  openPrOnly?: boolean
  includeReports?: boolean
  ownerDetail?: boolean
  deadlineMs?: number
  onDeadlineExpired?: () => void
  signal?: AbortSignal
}

type Dependencies = {
  states: LinkedWorkerStates
  detail: OwnerDetailWork
  workRuntime: BotWorkRuntime
  workerPr: (
    worker: BotWorkWorker,
    readWorkspace: ReturnType<typeof workspaceReader>,
    openPrOnly: boolean
  ) => Promise<BotItemPullRequest | null>
}
type Snapshot = Awaited<ReturnType<LinkedWorkerStates['readStates']>>
type Subscribers<T> = Map<PromiseWithResolvers<T | undefined>, Budget>
type Pr = BotItemPullRequest | null
type Budget = {
  cancel: Set<() => void>
  isExpired: () => boolean
  isAborted?: () => boolean
}
type Probe = { start: () => Promise<Pr>; subscribers: Subscribers<Pr> }
type Flight = {
  subscribers: Subscribers<Snapshot>
  generation: number
  source: unknown
  abort: AbortController
  preserveForWarmup: boolean
}

// Detach expired callers even if the underlying read never settles.
async function subscribe<T>(subscribers: Subscribers<T>, budget: Budget, onDetach?: () => void) {
  const result = Promise.withResolvers<T | undefined>()
  const cancel = () => {
    if (subscribers.delete(result)) {
      onDetach?.()
    }
    result.resolve(undefined)
  }
  subscribers.set(result, budget)
  budget.cancel.add(cancel)
  try {
    return await result.promise
  } finally {
    subscribers.delete(result)
    budget.cancel.delete(cancel)
  }
}

const scheduledKeeps = new WeakSet<Snapshot>()

function scheduleKeep(snapshot: Snapshot): void {
  if (scheduledKeeps.has(snapshot)) {
    return
  }
  scheduledKeeps.add(snapshot)
  const { keep } = snapshot
  setImmediate(() => {
    try {
      keep()
    } catch (error) {
      console.warn('[bots] items: could not keep linked workers', error)
    }
  })
}

/** Only the underlying read owns a slot. Its caller may stop waiting much earlier. */
export class OwnerDetailWork {
  private readonly probes = new Map<string, Subscribers<Pr>>()
  private readonly queued = new Map<string, Probe>()
  private generation = 0
  private readonly pending = new Map<string, Flight>()

  invalidate(): void {
    this.generation++
  }

  async snapshot(
    deps: Dependencies,
    refs: readonly string[],
    reports: boolean,
    budget: Budget
  ): Promise<Snapshot | undefined> {
    if (budget.isExpired()) {
      return undefined
    }
    const key = JSON.stringify([reports, refs])
    const source = deps.workRuntime.parts.orchestration.getOrchestrationDb()
    let flight = this.pending.get(key)
    const fresh = !flight || flight.source !== source || flight.abort.signal.aborted
    if (fresh) {
      flight = {
        subscribers: new Map(),
        generation: this.generation,
        source,
        abort: new AbortController(),
        preserveForWarmup: false
      }
      this.pending.set(key, flight)
    }
    const current = flight!
    const onDetach = () => {
      if (!budget.isAborted?.()) {
        current.preserveForWarmup = true
        return
      }
      if (!current.subscribers.size && !current.preserveForWarmup) {
        current.abort.abort()
        if (this.pending.get(key) === current) {
          this.pending.delete(key)
        }
      }
    }
    // A refresh after a write waits out the obsolete read without consuming its result.
    const result = subscribe(current.subscribers, budget, onDetach)
    if (fresh) {
      void this.load(deps.states, refs, reports, key, current)
    }
    if (current.generation === this.generation) {
      return result
    }
    await result.catch(() => undefined)
    return budget.isExpired() ? undefined : this.snapshot(deps, refs, reports, budget)
  }

  private async load(
    states: LinkedWorkerStates,
    refs: readonly string[],
    reports: boolean,
    key: string,
    flight: Flight
  ) {
    try {
      const snapshot = await states.readStates(refs, reports, false, flight.abort.signal)
      if (flight.abort.signal.aborted) {
        return
      }
      if (!flight.subscribers.size || flight.preserveForWarmup) {
        scheduleKeep(snapshot)
      }
      flight.subscribers.forEach((_, subscriber) => subscriber.resolve(snapshot))
    } catch (error) {
      if (flight.abort.signal.aborted) {
        return
      }
      flight.subscribers.forEach((_, subscriber) => subscriber.reject(error))
    } finally {
      if (this.pending.get(key) === flight) {
        this.pending.delete(key)
      }
    }
  }

  async probe(key: string, start: () => Promise<Pr>, budget: Budget) {
    if (budget.isExpired()) {
      return undefined
    }
    const running = this.probes.get(key)
    if (running) {
      return subscribe(running, budget)
    }
    let entry = this.queued.get(key)
    if (!entry) {
      entry = { start: async () => start(), subscribers: new Map() }
      if (this.probes.size < OWNER_DETAIL_PR_CONCURRENCY) {
        const result = subscribe(entry.subscribers, budget)
        void this.track(key, entry)
        return result
      }
      this.queued.set(key, entry)
    }
    return subscribe(entry.subscribers, budget, () => {
      if (!entry.subscribers.size && this.queued.get(key) === entry) {
        this.queued.delete(key)
      }
    })
  }

  private async track(key: string, { start, subscribers }: Probe) {
    this.probes.set(key, subscribers)
    try {
      const pr = await start()
      subscribers.forEach((_, subscriber) => subscriber.resolve(pr))
    } catch (error) {
      subscribers.forEach((_, subscriber) => subscriber.reject(error))
    } finally {
      this.probes.delete(key)
      for (const [nextKey, entry] of this.queued) {
        this.queued.delete(nextKey)
        for (const [caller, budget] of entry.subscribers) {
          if (budget.isExpired()) {
            entry.subscribers.delete(caller)
            caller.resolve(undefined)
          }
        }
        if (entry.subscribers.size) {
          void this.track(nextKey, entry)
          break
        }
      }
    }
  }
}

export async function readLinkedWorkersBounded(
  deps: Dependencies,
  refs: readonly string[],
  options: ReadLinkedWorkersOptions
): Promise<Map<string, WorkerRead>> {
  const signal = options.signal
  signal?.throwIfAborted()
  const unique = [...new Set(refs)]
  if (!unique.length) {
    return new Map()
  }
  const startedAt = performance.now()
  if (!options.ownerDetail) {
    return runAttempt(deps, unique, options, 0, startedAt)
  }
  const deadline = startedAt + (options.deadlineMs ?? OWNER_DETAIL_DEADLINE_MS)
  let finished = false
  let abortedBySignal = false
  const budget: Budget = {
    cancel: new Set<() => void>(),
    isExpired: () => finished || Boolean(signal?.aborted) || performance.now() >= deadline,
    isAborted: () => abortedBySignal
  }
  const cancelAll = (byAbort: boolean) => {
    if (finished) {
      return
    }
    finished = true
    abortedBySignal = byAbort
    for (const cancel of budget.cancel) {
      cancel()
    }
    budget.cancel.clear()
  }
  const aborted = Promise.withResolvers<void>()
  const onAbort = () => {
    cancelAll(true)
    aborted.resolve()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const attempt = runAttempt(deps, unique, options, 0, startedAt, budget).then(
      (reads) => ({ ok: true, reads }) as const,
      (error: unknown) => ({ ok: false, error }) as const
    )
    const raced = signal
      ? Promise.race([attempt, aborted.promise.then(() => ({ ok: false, aborted: true }) as const)])
      : attempt
    const settled = await awaitWithinDeadline(raced, deadline, () => performance.now())
    if (signal?.aborted) {
      signal.throwIfAborted()
    }
    if (settled.ok && !settled.value.ok) {
      if ('error' in settled.value) {
        throw settled.value.error
      }
      signal?.throwIfAborted()
      return new Map()
    }
    if (settled.ok && settled.value.ok && !budget.isExpired()) {
      return settled.value.reads
    }
    cancelAll(false)
    options.onDeadlineExpired?.()
    return new Map()
  } finally {
    signal?.removeEventListener('abort', onAbort)
    cancelAll(Boolean(signal?.aborted))
  }
}

async function runAttempt(
  deps: Dependencies,
  unique: readonly string[],
  options: ReadLinkedWorkersOptions,
  attempt: number,
  startedAt: number,
  budget?: Budget
): Promise<Map<string, WorkerRead>> {
  const { pullRequests = true, openPrOnly = false, includeReports = true, signal } = options
  const reads = new Map<string, WorkerRead>()
  const isExpired = () => (budget?.isExpired() ?? false) || Boolean(signal?.aborted)
  if (isExpired()) {
    return reads
  }
  let snapshot: Snapshot | undefined
  try {
    snapshot = budget
      ? await deps.detail.snapshot(deps, unique, includeReports, budget)
      : await deps.states.readStates(unique, includeReports, true, signal)
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    console.warn('[bots] items: could not read linked workers', error)
    return reads
  }
  if (!snapshot) {
    return reads
  }
  if (isExpired()) {
    if (!signal?.aborted) {
      scheduleKeep(snapshot)
    }
    return reads
  }
  const { states, stale } = snapshot
  const readWorkspace = workspaceReader(deps.workRuntime)
  const prs = new Map<string, Promise<Pr | undefined>>()
  const resolveRef = async (ref: string): Promise<void> => {
    const state = states.get(ref)
    if (state === undefined) {
      return
    }
    if (!state?.worker) {
      reads.set(ref, { worker: null, pr: null, report: null })
      return
    }
    const { worker } = state
    let pr = prs.get(worker.dispatchId)
    if (!pr && pullRequests) {
      const start = () => deps.workerPr(worker, readWorkspace, openPrOnly)
      pr =
        budget && worker.host === 'local' && worker.worktreeId
          ? deps.detail.probe(JSON.stringify([worker.worktreeId, openPrOnly]), start, budget)
          : start()
      prs.set(worker.dispatchId, pr)
    }
    const resolved = await pr
    if (!isExpired()) {
      reads.set(ref, { ...state, pr: resolved ?? null })
    }
  }
  if (budget) {
    let next = 0
    const lane = async () => {
      while (next < unique.length && !isExpired()) {
        await resolveRef(unique[next++])
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(unique.length, OWNER_DETAIL_PR_CONCURRENCY) }, lane)
    )
  } else {
    await Promise.all(unique.map(resolveRef))
  }
  const withinBudget = () =>
    attempt < 1 && performance.now() - startedAt < STALE_RETRY_BUDGET_MS && !isExpired()
  const canRetry = () => (budget ? withinBudget() : attempt < MAX_STALE_RETRIES)
  const retry = (!budget || withinBudget()) && (await stale(signal)) && canRetry()
  if (isExpired()) {
    if (!signal?.aborted) {
      scheduleKeep(snapshot)
    }
    return new Map()
  }
  if (retry || (snapshot.publish(reads) && canRetry())) {
    return runAttempt(deps, unique, options, attempt + 1, startedAt, budget)
  }
  signal?.throwIfAborted()
  scheduleKeep(snapshot)
  return reads
}
