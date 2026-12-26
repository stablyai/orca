import type { BotItemPullRequest } from '../../../shared/bots/items/bot-items'
import { awaitWithinDeadline } from '../../../shared/concurrency/promise-timeout-fallback'
import type { BotWorkWorker } from '../work/bot-work-types'
import { workspaceReader, type BotWorkRuntime } from '../work/bot-work-runtime'
import type { LinkedWorkerStates, LinkedWorkerState } from './bot-items-linked-worker-states'

const OWNER_DETAIL_DEADLINE_MS = 4_000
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
type Subscriber = PromiseWithResolvers<Snapshot | undefined>
type Budget = { cancel: Set<() => void>; isExpired: () => boolean }
type Flight = { subscribers: Set<Subscriber>; generation: number; source: unknown }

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
  private active = 0
  private readonly waiting = new Set<() => void>()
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
    const key = JSON.stringify([reports, refs])
    const source = deps.workRuntime.getOrchestrationDb()
    let flight = this.pending.get(key)
    if (!flight || flight.source !== source) {
      flight = { subscribers: new Set(), generation: this.generation, source }
      this.pending.set(key, flight)
      void this.load(deps.states, refs, reports, key, flight.subscribers)
    }
    // A refresh after a write waits out the obsolete read without consuming its result.
    const obsolete = flight.generation !== this.generation
    const subscriber = Promise.withResolvers<Snapshot | undefined>()
    flight.subscribers.add(subscriber)
    const cancel = () => {
      flight.subscribers.delete(subscriber)
      subscriber.resolve(undefined)
    }
    budget.cancel.add(cancel)
    let result: Snapshot | undefined
    try {
      result = await subscriber.promise
    } finally {
      budget.cancel.delete(cancel)
    }
    return obsolete && !budget.isExpired() ? this.snapshot(deps, refs, reports, budget) : result
  }

  private async load(
    states: LinkedWorkerStates,
    refs: readonly string[],
    reports: boolean,
    key: string,
    subscribers: Set<Subscriber>
  ) {
    try {
      const snapshot = await states.readStates(refs, reports, false)
      if (!subscribers.size) {
        scheduleKeep(snapshot)
      }
      for (const subscriber of subscribers) {
        subscriber.resolve(snapshot)
      }
    } catch (error) {
      for (const subscriber of subscribers) {
        subscriber.reject(error)
      }
    } finally {
      if (this.pending.get(key)?.subscribers === subscribers) {
        this.pending.delete(key)
      }
    }
  }

  get full(): boolean {
    return this.active >= OWNER_DETAIL_PR_CONCURRENCY
  }

  async available(budget: Budget): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.waiting.add(resolve)
    budget.cancel.add(resolve)
    try {
      await promise
    } finally {
      budget.cancel.delete(resolve)
      this.waiting.delete(resolve)
    }
  }

  async track<T>(probe: Promise<T>, result: PromiseWithResolvers<T>): Promise<void> {
    this.active++
    try {
      result.resolve(await probe)
    } catch (error) {
      result.reject(error)
    } finally {
      this.active--
      for (const wake of this.waiting) {
        wake()
      }
      this.waiting.clear()
    }
  }
}

export async function readLinkedWorkersBounded(
  deps: Dependencies,
  refs: readonly string[],
  options: ReadLinkedWorkersOptions
): Promise<Map<string, WorkerRead>> {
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
  const budget = {
    cancel: new Set<() => void>(),
    isExpired: () => finished || performance.now() >= deadline
  }
  try {
    const attempt = runAttempt(deps, unique, options, 0, startedAt, budget).then(
      (reads) => ({ ok: true, reads }) as const,
      (error: unknown) => ({ ok: false, error }) as const
    )
    const settled = await awaitWithinDeadline(attempt, deadline, () => performance.now())
    if (settled.ok && !settled.value.ok) {
      throw settled.value.error
    }
    if (settled.ok && settled.value.ok && !budget.isExpired()) {
      return settled.value.reads
    }
    options.onDeadlineExpired?.()
    return new Map()
  } finally {
    finished = true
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
  budget?: Budget
): Promise<Map<string, WorkerRead>> {
  const { pullRequests = true, openPrOnly = false, includeReports = true } = options
  const reads = new Map<string, WorkerRead>()
  const isExpired = () => budget?.isExpired() ?? false
  if (budget && pullRequests) {
    while (deps.detail.full && !isExpired()) {
      await deps.detail.available(budget)
    }
  }
  if (isExpired()) {
    return reads
  }
  let snapshot: Snapshot | undefined
  try {
    snapshot = budget
      ? await deps.detail.snapshot(deps, unique, includeReports, budget)
      : await deps.states.readStates(unique, includeReports)
  } catch (error) {
    console.warn('[bots] items: could not read linked workers', error)
    return reads
  }
  if (!snapshot) {
    return reads
  }
  if (isExpired()) {
    scheduleKeep(snapshot)
    return reads
  }
  const { states, stale } = snapshot
  const readWorkspace = workspaceReader(deps.workRuntime)
  const prs = new Map<string, Promise<BotItemPullRequest | null>>()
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
    let cancel: (() => void) | undefined
    if (!pr && pullRequests) {
      const probe = deps.workerPr(worker, readWorkspace, openPrOnly)
      if (budget) {
        // Only the detached resolvers survive expiry, never the lane or its snapshot.
        const result = Promise.withResolvers<BotItemPullRequest | null>()
        cancel = () => result.resolve(null)
        budget.cancel.add(cancel)
        void deps.detail.track(probe, result)
        pr = result.promise
      } else {
        pr = probe
      }
      prs.set(worker.dispatchId, pr)
    }
    const resolved = await pr
    if (cancel) {
      budget?.cancel.delete(cancel)
    }
    if (!isExpired()) {
      reads.set(ref, { ...state, pr: resolved ?? null })
    }
  }
  if (budget) {
    let next = 0
    let available: Promise<void> | undefined
    const lane = async () => {
      while (next < unique.length && !isExpired()) {
        if (pullRequests && deps.detail.full) {
          available ??= deps.detail.available(budget).finally(() => {
            available = undefined
          })
          await available
          continue
        }
        await resolveRef(unique[next++])
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(unique.length, OWNER_DETAIL_PR_CONCURRENCY) }, lane)
    )
  } else {
    await Promise.all(unique.map(resolveRef))
  }
  if (isExpired()) {
    return reads
  }
  const withinBudget = () =>
    attempt < 1 && performance.now() - startedAt < STALE_RETRY_BUDGET_MS && !isExpired()
  const retry = budget
    ? withinBudget() && (await stale()) && withinBudget()
    : (await stale()) && attempt < MAX_STALE_RETRIES
  if (retry) {
    return runAttempt(deps, unique, options, attempt + 1, startedAt, budget)
  }
  if (!isExpired()) {
    scheduleKeep(snapshot)
  }
  return reads
}
