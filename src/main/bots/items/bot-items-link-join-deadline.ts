import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import type { BotWorkWorker } from '../work/bot-work-types'
import { workspaceReader, type BotWorkRuntime } from '../work/bot-work-runtime'
import type { LinkedWorkerStates, LinkedWorkerState } from './bot-items-linked-worker-states'

const OWNER_DETAIL_DEADLINE_MS = 4_000
const OWNER_LIST_DEADLINE_MS = 6_000
const OWNER_DETAIL_PR_CONCURRENCY = 8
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
type Subscribers<T> = Map<PromiseWithResolvers<T | undefined>, Budget>
type Pr = BotItemPullRequest | null
type Budget = { cancel: Set<() => void>; isExpired: () => boolean }
type Probe = { start: () => Promise<Pr>; subscribers: Subscribers<Pr> }
type Flight = { subscribers: Subscribers<Snapshot>; generation: number; source: unknown }

// Detach expired callers even if the underlying read never settles.
async function subscribe<T>(subscribers: Subscribers<T>, budget: Budget, onEmpty?: () => void) {
  const result = Promise.withResolvers<T | undefined>()
  const cancel = () => {
    if (subscribers.delete(result) && !subscribers.size) {
      onEmpty?.()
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
    let flight = this.pending.get(key)
    if (!flight || flight.source !== source) {
      flight = { subscribers: new Map(), generation: this.generation, source }
      this.pending.set(key, flight)
      void this.load(deps.states, refs, reports, includeReportBody, key, flight.subscribers)
    }
    // A refresh after a write waits out the obsolete read without consuming its result.
    const result = subscribe(flight.subscribers, budget)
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
    subscribers: Subscribers<Snapshot>
  ) {
    try {
      const snapshot = await states.readStates(refs, reports, includeReportBody)
      if (!subscribers.size) {
        scheduleKeep(snapshot)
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
      if (this.probes.size < OWNER_DETAIL_PR_CONCURRENCY) {
        const result = subscribe(entry.subscribers, budget)
        void this.track(key, entry)
        return result
      }
      this.queued.set(key, entry)
    }
    return subscribe(entry.subscribers, budget, () => {
      if (this.queued.get(key) === entry) {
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
  if (signal?.aborted) {
    throw signal.reason
  }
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
  let finished = false
  const budget = {
    cancel: new Set<() => void>(),
    isExpired: () => finished || performance.now() >= deadline
  }
  const partial: { reads: Map<string, WorkerRead> } = { reads: new Map() }
  let abortListener: (() => void) | undefined
  try {
    const attempt = runAttempt(deps, unique, options, 0, startedAt, budget, partial).then(
      (reads) => ({ ok: true, reads }) as const,
      (error: unknown) => ({ ok: false, error }) as const
    )
    const raced = signal
      ? Promise.race([
          attempt,
          new Promise<{ ok: false; error: unknown }>((resolve) => {
            abortListener = () => {
              finished = true
              for (const cancel of budget.cancel) {
                cancel()
              }
              resolve({ ok: false, error: signal.reason })
            }
            signal.addEventListener('abort', abortListener, { once: true })
          })
        ])
      : attempt
    const settled = await awaitWithinDeadline(raced, deadline, () => performance.now())
    if (signal?.aborted) {
      throw signal.reason
    }
    if (settled.ok && !settled.value.ok) {
      throw settled.value.error
    }
    if (settled.ok && settled.value.ok && !budget.isExpired()) {
      return settled.value.reads
    }
    options.onDeadlineExpired?.()
    return options.ownerList ? new Map(partial.reads) : new Map()
  } finally {
    finished = true
    if (signal && abortListener) {
      signal.removeEventListener('abort', abortListener)
    }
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
  budget?: Budget,
  partial?: { reads: Map<string, WorkerRead> }
): Promise<Map<string, WorkerRead>> {
  const { pullRequests = true, openPrOnly = false, includeReports = true } = options
  const includeReportBody = options.includeReportBody ?? !(options.ownerDetail || options.ownerList)
  const reads = new Map<string, WorkerRead>()
  const isExpired = () => budget?.isExpired() ?? false
  if (isExpired()) {
    return reads
  }
  let snapshot: Snapshot | undefined
  try {
    snapshot = budget
      ? await deps.detail.snapshot(deps, unique, includeReports, includeReportBody, budget)
      : await deps.states.readStates(unique, includeReports, includeReportBody)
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
  if (options.ownerList) {
    for (const ref of unique) {
      const state = states.get(ref)
      if (state === undefined) {
        continue
      }
      reads.set(
        ref,
        state?.worker ? { ...state, pr: null } : { worker: null, pr: null, report: null }
      )
    }
    if (partial) {
      partial.reads = reads
    }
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
    return runAttempt(deps, unique, options, attempt + 1, startedAt, budget, partial)
  }
  scheduleKeep(snapshot)
  return reads
}
