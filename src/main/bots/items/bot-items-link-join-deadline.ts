import type { BotItemPullRequest } from '../../../shared/bots/items/bot-items'
import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { awaitWithinDeadline } from '../../../shared/concurrency/promise-timeout-fallback'
import type { BotWorkWorker } from '../work/bot-work-types'
import { workspaceReader, type BotWorkRuntime } from '../work/bot-work-runtime'
import type { LinkedWorkerStates, LinkedWorkerState } from './bot-items-linked-worker-states'

export const OWNER_DETAIL_DEADLINE_MS = 4_000
export const OWNER_DETAIL_PR_CONCURRENCY = 8
export const LINKED_WORKER_DEADLINE = Symbol('deadline')

export type LinkedWorkerStatesRead = {
  states: Map<string, LinkedWorkerState | null>
  keep: () => void
  stale: () => Promise<boolean>
}

export function checkLinkedWorkerDeadline(deadlineMs?: number): void {
  if (deadlineMs !== undefined && performance.now() >= deadlineMs) {
    throw LINKED_WORKER_DEADLINE
  }
}

export async function catchLinkedWorkerDeadline<T>(
  promise: Promise<T>,
  fallback: () => T
): Promise<T> {
  try {
    return await promise
  } catch (error) {
    if (error === LINKED_WORKER_DEADLINE) {
      return fallback()
    }
    throw error
  }
}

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

type AttemptOutcome =
  | { ok: true; reads: Map<string, WorkerRead>; expired: boolean }
  | { ok: false; error: unknown }

type WorkerPrReader = (
  worker: BotWorkWorker,
  readWorkspace: ReturnType<typeof workspaceReader>,
  openPrOnly: boolean
) => Promise<BotItemPullRequest | null>

/** Runs `readLinkedWorkers`, bounding `ownerDetail` under one monotonic deadline without masking real errors. */
export async function readLinkedWorkersBounded(
  deps: { states: LinkedWorkerStates; workRuntime: BotWorkRuntime; workerPr: WorkerPrReader },
  refs: readonly string[],
  options: ReadLinkedWorkersOptions = {}
): Promise<Map<string, WorkerRead>> {
  const unique = [...new Set(refs)]
  if (unique.length === 0) {
    return new Map()
  }
  const startedAt = performance.now()
  if (!options.ownerDetail) {
    return (await runAttempt(deps, unique, options, 0, startedAt, undefined, () => false)).reads
  }
  const deadline = startedAt + (options.deadlineMs ?? OWNER_DETAIL_DEADLINE_MS)
  let timedOut = false
  const isExpired = () => timedOut || performance.now() >= deadline
  const attempt: Promise<AttemptOutcome> = runAttempt(
    deps,
    unique,
    options,
    0,
    startedAt,
    deadline,
    isExpired
  ).then(
    (result) => ({ ok: true, ...result }),
    (error: unknown) => ({ ok: false, error })
  )
  const settled = await awaitWithinDeadline(attempt, deadline, () => performance.now())
  if (!settled.ok) {
    timedOut = true
    options.onDeadlineExpired?.()
    return new Map()
  }
  if (!settled.value.ok) {
    throw settled.value.error
  }
  if (settled.value.expired) {
    timedOut = true
    options.onDeadlineExpired?.()
    return new Map()
  }
  return settled.value.reads
}

async function runAttempt(
  deps: { states: LinkedWorkerStates; workRuntime: BotWorkRuntime; workerPr: WorkerPrReader },
  unique: readonly string[],
  options: ReadLinkedWorkersOptions,
  attempt: number,
  startedAt: number,
  deadline: number | undefined,
  isExpired: () => boolean
): Promise<{ reads: Map<string, WorkerRead>; expired: boolean }> {
  const { pullRequests = true, openPrOnly = false, includeReports = true, ownerDetail } = options
  const reads = new Map<string, WorkerRead>()
  if (isExpired()) {
    return { reads, expired: true }
  }
  let snapshot: Awaited<ReturnType<LinkedWorkerStates['readStates']>>
  try {
    snapshot = await deps.states.readStates(unique, includeReports, !ownerDetail, deadline)
  } catch (error) {
    if (isExpired()) {
      return { reads: new Map(), expired: true }
    }
    // Orchestration unreadable: every link reads `unknown`, never success or failure.
    console.warn('[bots] items: could not read linked workers', error)
    return { reads, expired: false }
  }
  if (isExpired()) {
    return { reads: new Map(), expired: true }
  }
  const { states, keep, stale } = snapshot
  const readWorkspace = workspaceReader(deps.workRuntime, new Map(), new Map())
  const prs = new Map<string, Promise<BotItemPullRequest | null>>()
  const resolveRef = async (ref: string): Promise<void> => {
    if (isExpired() || !states.has(ref)) {
      return
    }
    const state = states.get(ref) ?? null
    if (!state?.worker) {
      reads.set(ref, { worker: null, pr: null, report: null })
      return
    }
    const { worker } = state
    let pr = prs.get(worker.dispatchId)
    if (!pr) {
      pr = pullRequests ? deps.workerPr(worker, readWorkspace, openPrOnly) : Promise.resolve(null)
      prs.set(worker.dispatchId, pr)
    }
    const resolvedPr = await pr
    if (!isExpired()) {
      reads.set(ref, { ...state, pr: resolvedPr })
    }
  }
  await (ownerDetail
    ? forEachWithConcurrency(unique, OWNER_DETAIL_PR_CONCURRENCY, resolveRef)
    : Promise.all(unique.map(resolveRef)))
  if (isExpired()) {
    return { reads: new Map(), expired: true }
  }
  const withinBudget = () =>
    attempt < 1 && performance.now() - startedAt < STALE_RETRY_BUDGET_MS && !isExpired()
  const retry = ownerDetail
    ? withinBudget() && (await stale()) && withinBudget()
    : (await stale()) && attempt < MAX_STALE_RETRIES
  if (isExpired()) {
    return { reads: new Map(), expired: true }
  }
  if (retry) {
    return runAttempt(deps, unique, options, attempt + 1, startedAt, deadline, isExpired)
  }
  setImmediate(keep)
  return { reads, expired: false }
}
