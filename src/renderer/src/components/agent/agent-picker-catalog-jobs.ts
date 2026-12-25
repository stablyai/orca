import { shallow } from '@/store/shallow'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { readAgentSessionErrorRefusal } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import {
  isRecoverableRemoteRuntimeConnectionError,
  isRuntimeRpcQueueOverloadError,
  toRemoteRuntimeClientErrorLike
} from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'

const MAX_PENDING_DEMAND_MODELS = 32
const hasUnknownEfforts = (view: AgentPickerEntry | undefined, model: string) =>
  view !== undefined &&
  view.catalog.origin !== 'unknown' &&
  view.catalog.models.some((row) => row.id === model && row.effortsKnown === false)

/** `relist`: a Refresh the next read must carry; `selectedModel`/`pendingModels`: models demanding effort discovery. */
export type AgentPickerCatalogJob = {
  index: number
  relist?: true
  selectedModel?: string
  pendingModels?: string[]
  demandedModels?: Set<string>
}
export function resetAgentPickerJob(job: AgentPickerCatalogJob): AgentPickerCatalogJob {
  return { index: job.index, ...(job.relist ? { relist: job.relist } : {}) }
}
export function clearAgentPickerJobDemand(job: AgentPickerCatalogJob): void {
  delete job.selectedModel
  delete job.pendingModels
}
export function requeueAgentPickerCatalogs(
  entries: AgentPickerEntry[],
  jobs: AgentPickerCatalogJob[],
  queued: { catalog: Set<number>; refresh: Set<number> },
  matches: (view: AgentPickerEntry) => boolean,
  mode?: 'relist' | 'invalidate'
): AgentPickerEntry[] {
  return jobs.reduce((next, job, index) => {
    const view = next[job.index]
    if ((!mode && view.catalogRead === 'pending') || !matches(view)) {
      return next
    }
    jobs[index] =
      mode === 'invalidate'
        ? resetAgentPickerJob(job)
        : mode === 'relist'
          ? { index: job.index, relist: true }
          : job
    queued.refresh.delete(index)
    queued.catalog.add(index)
    return updateAgentPickerCatalog(next, job, {
      ...(mode === 'invalidate' ? { catalog: { origin: 'unknown' as const } } : {}),
      catalogRead: 'pending'
    })
  }, entries)
}
export function demandAgentPickerJobModel(
  entries: readonly AgentPickerEntry[],
  jobs: AgentPickerCatalogJob[],
  agent: string,
  model: string
): number {
  const index = jobs.findIndex((job) => entries[job.index]?.agent === agent)
  const job = index === -1 ? undefined : jobs[index]
  if (
    !job ||
    job.selectedModel === model ||
    job.demandedModels?.has(model) ||
    job.pendingModels?.includes(model) ||
    !hasUnknownEfforts(entries[job.index], model)
  ) {
    return -1
  }
  if (job.selectedModel) {
    if ((job.pendingModels?.length ?? 0) < MAX_PENDING_DEMAND_MODELS) {
      job.pendingModels = [...(job.pendingModels ?? []), model]
    }
    return -1
  }
  jobs[index] = { ...job, selectedModel: model }
  return index
}
export function advanceAgentPickerJobModel(
  entries: readonly AgentPickerEntry[],
  jobs: AgentPickerCatalogJob[],
  index: number
): boolean {
  const job = jobs[index]
  if (!job) {
    return false
  }
  if (job.selectedModel) {
    ;(job.demandedModels ??= new Set()).add(job.selectedModel)
    delete job.selectedModel
  }
  const queue = job.pendingModels ?? []
  while (queue.length > 0) {
    const next = queue.shift()!
    if (!job.demandedModels?.has(next) && hasUnknownEfforts(entries[job.index], next)) {
      jobs[index] = { ...job, selectedModel: next, pendingModels: queue }
      return true
    }
  }
  return false
}
export function agentPickerCatalogJobs(entries: AgentPickerEntry[]): AgentPickerCatalogJob[] {
  return entries.flatMap((entry, index) =>
    entry.surfaces.length && entry.catalogRead !== 'unsupported' ? [{ index }] : []
  )
}
// Only contact lost or being re-established retries; a timeout or a busy client fails fast.
function agentPickerCatalogReconnecting(error: unknown): boolean {
  const like = toRemoteRuntimeClientErrorLike(error)
  const message = like.message.toLowerCase()
  return (
    isRecoverableRemoteRuntimeConnectionError(like) &&
    !isRuntimeRpcQueueOverloadError(like) &&
    (like.code === undefined
      ? !/timed out|limit reached/.test(message)
      : !['runtime_timeout', 'timeout', 'remote_runtime_busy'].includes(like.code))
  )
}
export function agentPickerCatalogFailure(error: unknown): 'unsupported' | 'failed' | 'retry' {
  // Why: hosts before 1.4.248 refuse a session-less catalog read until something starts their
  // chat host, so that refusal is retryable, not final.
  const refusal = readAgentSessionErrorRefusal(error)
  if (
    refusal?.code === 'structured_agent_session_unsupported' &&
    refusal.details?.reason === 'hostDisabled'
  ) {
    return 'retry'
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'method_not_found' ||
      error.code === 'structured_agent_session_unsupported' ||
      error.code === 'forbidden')
  ) {
    return 'unsupported'
  }
  return agentPickerCatalogReconnecting(error) ? 'retry' : 'failed'
}
export type AgentPickerSupportRead = {
  state: 'queued' | 'pending' | 'settled' | 'failed'
  value?: AgentPickerEntry['structured']
  /** A prior read settled successfully; its value stays visible while a reopen re-read runs. */
  hasSettled?: true
}

function retainedSupport(
  read: AgentPickerSupportRead | undefined
): Partial<Pick<AgentPickerSupportRead, 'hasSettled' | 'value'>> {
  return read?.hasSettled
    ? {
        hasSettled: true,
        ...(read.value !== undefined ? { value: read.value } : {})
      }
    : {}
}

export function requeueSupportRead(read: AgentPickerSupportRead): AgentPickerSupportRead {
  return { state: 'queued', ...retainedSupport(read) }
}

export function requeueSupportReads(
  supports: Map<number, AgentPickerSupportRead>,
  queued: Set<number>
): void {
  for (const [i, read] of supports) {
    if (read.state === 'settled' || read.state === 'failed') {
      supports.set(i, requeueSupportRead(read))
      queued.add(i)
    }
  }
}

export function startedSupportRead(
  previous: AgentPickerSupportRead | undefined
): AgentPickerSupportRead {
  return { state: 'pending', ...retainedSupport(previous) }
}

export function failedSupportRead(
  previous: AgentPickerSupportRead | undefined
): AgentPickerSupportRead {
  return { state: 'failed', ...retainedSupport(previous) }
}
export function projectAgentPickerEntries(
  defaults: readonly AgentPickerEntry[],
  entries: readonly AgentPickerEntry[],
  supports: ReadonlyMap<number, AgentPickerSupportRead>,
  reopen: boolean
): AgentPickerEntry[] {
  return defaults.map((entry, i) => {
    const read = supports.get(i)
    const next = {
      ...entry,
      catalog: entries[i].catalog,
      catalogRead: entries[i].catalogRead,
      ...(read ? projectAgentPickerSupportRead(entry, read, reopen) : {})
    }
    return shallow(entries[i], next) ? entries[i] : next
  })
}
function projectAgentPickerSupportRead(
  entry: AgentPickerEntry,
  read: AgentPickerSupportRead,
  reopen: boolean
): Pick<AgentPickerEntry, 'structured' | 'structuredDefaultsPending' | 'structuredDefaultsUnread'> {
  // A reopen reads launch support again, but keeps the last settled result until it lands.
  if (read.hasSettled && read.value !== undefined && (read.state !== 'settled' || reopen)) {
    return {
      structured: read.value || entry.structured,
      structuredDefaultsPending: !read.value && entry.structuredDefaultsPending !== false
    }
  }
  // A reopen reads launch support again, so a completed read stands only until then.
  if (read.state === 'queued' || read.state === 'pending' || reopen) {
    return { structured: entry.structured, structuredDefaultsPending: true }
  }
  if (read.state === 'failed' && entry.structuredDefaultsPending !== false) {
    // Unlocks once host settings load, without the seed the host keeps applying itself.
    return {
      structured: entry.structured,
      structuredDefaultsPending: entry.defaultsPending === true,
      structuredDefaultsUnread: true
    }
  }
  return {
    structured: read.value || entry.structured,
    structuredDefaultsPending: !read.value && entry.structuredDefaultsPending !== false
  }
}
export function updateAgentPickerCatalog(
  entries: AgentPickerEntry[],
  job: AgentPickerCatalogJob,
  patch: Partial<Pick<AgentPickerEntry, 'catalog' | 'catalogRead'>>
) {
  const before = entries[job.index]
  const next = { ...before, ...patch }
  return shallow(before, next)
    ? entries
    : entries.map((row, index) => (index === job.index ? next : row))
}

// Transient failures (an older host still starting its chat host, a dropped bridge) recover
// within seconds; a few spaced retries keep an open picker from settling on built-in models.
export const AGENT_PICKER_CATALOG_RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const

/** Bounded retries per job; a new job (reopen or invalidation) starts over. */
export class AgentPickerCatalogRetries {
  private attempts = new WeakMap<AgentPickerCatalogJob, number>()
  private timers = new Set<ReturnType<typeof setTimeout>>()

  schedule(job: AgentPickerCatalogJob, retry: () => void): boolean {
    const attempt = this.attempts.get(job) ?? 0
    if (attempt >= AGENT_PICKER_CATALOG_RETRY_DELAYS_MS.length) {
      return false
    }
    this.attempts.set(job, attempt + 1)
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      retry()
    }, AGENT_PICKER_CATALOG_RETRY_DELAYS_MS[attempt])
    this.timers.add(timer)
    return true
  }

  /** What a failed read shows: still pending while a transient failure waits for its retry. */
  failed(
    error: unknown,
    job: AgentPickerCatalogJob,
    open: boolean,
    retry: () => void
  ): 'pending' | 'unsupported' | 'failed' {
    const failure = agentPickerCatalogFailure(error)
    if (failure !== 'retry') {
      return failure
    }
    return open && this.schedule(job, retry) ? 'pending' : 'failed'
  }

  cancel() {
    this.timers.forEach(clearTimeout)
    this.timers.clear()
  }
}
