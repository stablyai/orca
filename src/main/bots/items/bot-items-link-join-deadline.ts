import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import type { BotWorkWorker } from '../work/bot-work-types'
import { workspaceReader, type BotWorkRuntime } from '../work/bot-work-runtime'
import type { LinkedWorkerStates, LinkedWorkerState } from './bot-items-linked-worker-states'

export const OWNER_DETAIL_DEADLINE_MS = 4_000
const OWNER_LIST_DEADLINE_MS = 6_000
const OWNER_DETAIL_PR_CONCURRENCY = 8
const OWNER_LIST_PR_CONCURRENCY = 6
const MAX_STALE_RETRIES = 2
const STALE_RETRY_BUDGET_MS = 2_000

export type WorkerRead = LinkedWorkerState & { pr: BotItemPullRequest | null }

export type ReadLinkedWorkersOptions = {
  pullRequests?: boolean
  openPrOnly?: boolean
  includeReports?: boolean
  includeReportBody?: boolean
  ownerDetail?: boolean
  ownerList?: boolean
  deadlineMs?: number
  signal?: AbortSignal
  onDeadlineExpired?: (refs?: {
    unresolvedWorkerRefs?: string[]
    unresolvedPrRefs?: string[]
  }) => void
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
type PartialList = {
  reads: Map<string, WorkerRead>
  pending?: Set<string>
  publish?: Snapshot['publish']
}
type Budget = {
  caller?: AbortSignal
  list?: boolean
  cancel: Set<() => void>
  isExpired: () => boolean
}
type Probe = { start: () => Promise<Pr>; subscribers: Subscribers<Pr> }
type Flight = {
  warm?: boolean
  controller: AbortController
  subscribers: Subscribers<Snapshot>
  generation: number
  source: unknown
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

function scheduleKeep({ keep }: Snapshot): void {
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
  private listProbes = 0
  private generation = 0
  private readonly pending = new Map<string, Flight>()

  invalidate(): void {
    this.generation++
  }

  async snapshot(
    deps: Dependencies,
    refs: readonly string[],
    reports: boolean,
    includeReportBody: boolean,
    budget: Budget
  ): Promise<Snapshot | undefined> {
    const key = JSON.stringify([reports, includeReportBody, refs])
    const source = deps.workRuntime.getOrchestrationDb()
    const existing = this.pending.get(key)
    const flight: Flight =
      existing && existing.source === source
        ? existing
        : {
            controller: new AbortController(),
            subscribers: new Map(),
            generation: this.generation,
            source
          }
    const result = subscribe(flight.subscribers, budget, () => {
      flight.warm ||= !budget.caller?.aborted
      if (flight.warm || flight.subscribers.size) {
        return
      }
      flight.controller.abort()
      if (this.pending.get(key) === flight) {
        this.pending.delete(key)
      }
    })
    if (flight !== existing) {
      this.pending.set(key, flight)
      void this.load(deps.states, refs, reports, includeReportBody, key, flight)
    }
    // A refresh after a write waits out the obsolete read without consuming its result.
    if (flight.generation === this.generation) {
      return result
    }
    await result.catch(() => undefined)
    return budget.isExpired()
      ? undefined
      : this.snapshot(deps, refs, reports, includeReportBody, budget)
  }

  private async load(
    states: LinkedWorkerStates,
    refs: readonly string[],
    reports: boolean,
    includeReportBody: boolean,
    key: string,
    flight: Flight
  ) {
    const { subscribers, controller } = flight
    try {
      const snapshot = await states.readStates(refs, reports, includeReportBody, controller.signal)
      const warming = flight.generation !== this.generation || !subscribers.size
      if (warming && !controller.signal.aborted) {
        try {
          await snapshot.keep()
        } catch (error) {
          console.warn('[bots] items: could not keep linked workers', error)
        }
      }
      subscribers.forEach((_, subscriber) => subscriber.resolve(snapshot))
    } catch (error) {
      subscribers.forEach((_, subscriber) => subscriber.reject(error))
    } finally {
      if (this.pending.get(key)?.subscribers === subscribers) {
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
    }
    if (
      this.probes.size < OWNER_DETAIL_PR_CONCURRENCY &&
      (!budget.list || this.listProbes < OWNER_LIST_PR_CONCURRENCY)
    ) {
      this.queued.delete(key)
      const result = subscribe(entry.subscribers, budget)
      void this.track(key, entry, !!budget.list)
      return result
    }
    this.queued.set(key, entry)
    return subscribe(entry.subscribers, budget, () => {
      if (!entry.subscribers.size && this.queued.get(key) === entry) {
        this.queued.delete(key)
      }
    })
  }

  private async track(key: string, { start, subscribers }: Probe, list: boolean) {
    if (list) {
      this.listProbes++
    }
    this.probes.set(key, subscribers)
    try {
      const pr = await start()
      subscribers.forEach((_, subscriber) => subscriber.resolve(pr))
    } catch (error) {
      subscribers.forEach((_, subscriber) => subscriber.reject(error))
    } finally {
      this.probes.delete(key)
      if (list) {
        this.listProbes--
      }
      for (const [nextKey, entry] of this.queued) {
        for (const [caller, budget] of entry.subscribers) {
          if (budget.isExpired()) {
            entry.subscribers.delete(caller)
            caller.resolve(undefined)
          }
        }
        const listOnly = entry.subscribers.values().every((budget) => budget.list)
        if (entry.subscribers.size && listOnly && this.listProbes >= OWNER_LIST_PR_CONCURRENCY) {
          continue
        }
        this.queued.delete(nextKey)
        if (entry.subscribers.size) {
          void this.track(nextKey, entry, listOnly)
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
  if (!options.ownerDetail && !options.ownerList) {
    return runAttempt(deps, unique, options, 0, startedAt)
  }
  const defaultDeadlineMs = options.ownerList ? OWNER_LIST_DEADLINE_MS : OWNER_DETAIL_DEADLINE_MS
  const deadline = startedAt + (options.deadlineMs ?? defaultDeadlineMs)
  const controller = new AbortController()
  const budget = {
    caller: signal,
    signal: controller.signal,
    list: options.ownerList,
    cancel: new Set<() => void>(),
    isExpired: () => controller.signal.aborted || !!signal?.aborted || performance.now() >= deadline
  }
  const partial: PartialList = { reads: new Map() }
  const aborted = Promise.withResolvers<never>()
  const abort = () => {
    stop()
    aborted.reject(signal?.reason)
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const attempt = runAttempt(deps, unique, options, 0, startedAt, budget, partial).then(
      (reads) => ({ ok: true, reads }) as const,
      (error: unknown) => ({ ok: false, error }) as const
    )
    const raced = signal ? Promise.race([attempt, aborted.promise]) : attempt
    const settled = await awaitWithinDeadline(raced, deadline, () => performance.now())
    signal?.throwIfAborted()
    if (settled.ok && !settled.value.ok) {
      throw settled.value.error
    }
    const result =
      settled.ok && settled.value.ok && !budget.isExpired() ? settled.value.reads : null
    if (!options.ownerList) {
      if (!result) {
        options.onDeadlineExpired?.()
      }
      return result ?? new Map()
    }
    const reads = result ?? new Map(partial.reads)
    if (!result) {
      partial.publish?.(reads, false)
    }
    if (result && reads.size === unique.length) {
      return reads
    }
    const missing = unique.filter((ref) => !reads.has(ref))
    const pending = [...(partial.pending ?? [])].filter((ref) => reads.has(ref))
    options.onDeadlineExpired?.({
      ...(missing.length && { unresolvedWorkerRefs: missing }),
      ...(pending.length && { unresolvedPrRefs: pending })
    })
    return reads
  } finally {
    signal?.removeEventListener('abort', abort)
    stop()
  }
  function stop() {
    controller.abort()
    for (const cancel of budget.cancel) {
      cancel()
    }
  }
}

async function runAttempt(
  deps: Dependencies,
  unique: readonly string[],
  options: ReadLinkedWorkersOptions,
  attempt: number,
  startedAt: number,
  budget?: Budget & { signal: AbortSignal },
  partial?: PartialList
): Promise<Map<string, WorkerRead>> {
  const { pullRequests = true, openPrOnly = false, includeReports = true } = options
  const includeReportBody = options.includeReportBody ?? !(options.ownerDetail || options.ownerList)
  const reads = new Map<string, WorkerRead>()
  const isExpired = () => budget?.isExpired() ?? options.signal?.aborted ?? false
  if (isExpired()) {
    return reads
  }
  let snapshot: Snapshot | undefined
  try {
    snapshot = budget
      ? await deps.detail.snapshot(deps, unique, includeReports, includeReportBody, budget)
      : await deps.states.readStates(unique, includeReports, includeReportBody, options.signal)
  } catch (error) {
    options.signal?.throwIfAborted()
    console.warn('[bots] items: could not read linked workers', error)
    return reads
  }
  if (!snapshot || options.signal?.aborted) {
    return reads
  }
  if (isExpired()) {
    scheduleKeep(snapshot)
    return reads
  }
  const { states, stale } = snapshot
  if (options.ownerList && partial) {
    const pending = new Set<string>()
    for (const ref of unique) {
      const state = states.get(ref)
      if (state === undefined) {
        continue
      }
      const prior = partial.reads.get(ref)
      const same = state?.worker && prior?.worker?.dispatchId === state.worker.dispatchId
      if (state?.worker && pullRequests && !same) {
        pending.add(ref)
      }
      reads.set(
        ref,
        state?.worker
          ? { ...state, pr: same ? prior.pr : null }
          : { worker: null, pr: null, report: null }
      )
    }
    partial.reads = reads
    partial.pending = pending
    partial.publish = snapshot.publish
  }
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
    if (!pr && pullRequests && !isExpired()) {
      const start = () => deps.workerPr(worker, readWorkspace, openPrOnly)
      pr =
        budget && worker.host === 'local' && worker.worktreeId
          ? deps.detail.probe(JSON.stringify([worker.worktreeId, openPrOnly]), start, budget)
          : start()
      prs.set(worker.dispatchId, pr)
    }
    const resolved = await pr
    if (!isExpired()) {
      partial?.pending?.delete(ref)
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
    const lanes = options.ownerList ? OWNER_LIST_PR_CONCURRENCY : OWNER_DETAIL_PR_CONCURRENCY
    await Promise.all(Array.from({ length: Math.min(unique.length, lanes) }, lane))
  } else {
    await Promise.all(unique.map(resolveRef))
  }
  const withinBudget = () =>
    attempt < 1 && performance.now() - startedAt < STALE_RETRY_BUDGET_MS && !isExpired()
  const canRetry = () => (budget ? withinBudget() : attempt < MAX_STALE_RETRIES)
  const retry =
    (!budget || withinBudget()) &&
    (await stale(budget ? budget.signal : options.signal)) &&
    canRetry()
  if (options.signal?.aborted) {
    return new Map()
  }
  if (isExpired()) {
    scheduleKeep(snapshot)
    return new Map()
  }
  if (retry || (snapshot.publish(reads) && canRetry())) {
    return runAttempt(deps, unique, options, attempt + 1, startedAt, budget, partial)
  }
  scheduleKeep(snapshot)
  return reads
}
