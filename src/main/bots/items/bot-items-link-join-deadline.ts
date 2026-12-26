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
type Subscribers<T> = Set<PromiseWithResolvers<T | undefined>>
type Pr = BotItemPullRequest | null
type Budget = { cancel: Set<() => void>; isExpired: () => boolean }
type Flight = { subscribers: Subscribers<Snapshot>; generation: number; source: unknown }

// Detach expired callers even if the underlying read never settles.
async function subscribe<T>(subscribers: Subscribers<T>, budget: Budget) {
  const result = Promise.withResolvers<T | undefined>()
  const cancel = () => result.resolve(undefined)
  subscribers.add(result)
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
  private readonly waiting: Subscribers<void> = new Set()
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
    const result = subscribe(flight.subscribers, budget)
    if (flight.generation === this.generation) {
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
    subscribers: Subscribers<Snapshot>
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

  async probe(key: string, start: () => Promise<Pr>, budget: Budget) {
    while (!budget.isExpired()) {
      const existing = this.probes.get(key)
      if (existing) {
        this.wakeNext()
        return subscribe(existing, budget)
      }
      if (this.probes.size < OWNER_DETAIL_PR_CONCURRENCY) {
        const subscribers: Subscribers<Pr> = new Set()
        this.probes.set(key, subscribers)
        const result = subscribe(subscribers, budget)
        void this.track(key, start, subscribers)
        return result
      }
      await subscribe(this.waiting, budget)
    }
    this.wakeNext()
    return undefined
  }

  private wakeNext(): void {
    if (this.probes.size >= OWNER_DETAIL_PR_CONCURRENCY) {
      return
    }
    const waiter = this.waiting.values().next().value
    if (waiter) {
      this.waiting.delete(waiter)
      waiter.resolve()
    }
  }

  private async track(key: string, start: () => Promise<Pr>, subscribers: Subscribers<Pr>) {
    try {
      const pr = await start()
      for (const subscriber of subscribers) {
        subscriber.resolve(pr)
      }
    } catch (error) {
      for (const subscriber of subscribers) {
        subscriber.reject(error)
      }
    } finally {
      this.probes.delete(key)
      this.wakeNext()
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
  const retry = budget
    ? withinBudget() && (await stale()) && withinBudget()
    : (await stale()) && attempt < MAX_STALE_RETRIES
  if (retry) {
    return runAttempt(deps, unique, options, attempt + 1, startedAt, budget)
  }
  scheduleKeep(snapshot)
  return reads
}
