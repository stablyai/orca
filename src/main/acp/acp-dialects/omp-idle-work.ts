import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpIdleWorkChange } from '../timeline/acp-idle-work'

const TERMINAL_ASYNC_STATES = new Set(['completed', 'failed', 'cancelled'])
const TERMINAL_SERVICE_STATES = new Set(['exited', 'failed'])
const TERMINAL_OPERATION_STATES = new Set(['completed', 'partial', 'cancelled', 'failed'])
const SETTLED_CANCEL_STATUSES = new Set(['cancelled', 'already_completed', 'not_found'])
const EVAL_AGENT_OPS = new Set(['agent', 'workpool'])

const detailsEnvelopeSchema = lazyZodSchema(() =>
  z.looseObject({ details: z.looseObject({}).optional() })
)
const recordSchema = lazyZodSchema(() => z.looseObject({}))
const asyncDetailsSchema = lazyZodSchema(() =>
  z.looseObject({
    state: z.string().optional(),
    jobId: z.string().min(1).optional(),
    type: z.string().optional()
  })
)
// DaemonSnapshot (17.x–18.x) uses `name`; UnitSnapshot (19.x+) uses `key`.
const daemonSnapshotSchema = lazyZodSchema(() =>
  z.looseObject({
    name: z.string().trim().min(1).optional(),
    key: z.string().trim().min(1).optional(),
    state: z.string().optional()
  })
)
const operationDetailsSchema = lazyZodSchema(() =>
  z.looseObject({ operationId: z.string().min(1), phase: z.string().optional() })
)
const jobRowSchema = lazyZodSchema(() =>
  z.looseObject({ id: z.string().min(1), status: z.string().optional() })
)
const agentRowSchema = lazyZodSchema(() =>
  z.looseObject({ id: z.string().min(1), live: z.boolean().optional() })
)
const statusEventSchema = lazyZodSchema(() => z.looseObject({ op: z.string().optional() }))
export const ompAsyncInputSchema = lazyZodSchema(() => z.looseObject({ async: z.literal(true) }))
const filteredWaitInputSchema = lazyZodSchema(() => z.looseObject({ ids: z.unknown().optional() }))

function hasWaitJobFilter(input: unknown): boolean {
  const parsed = filteredWaitInputSchema.safeParse(input)
  if (!parsed.success) {
    return true
  }
  const { ids } = parsed.data
  return ids !== undefined && ids !== null && (!Array.isArray(ids) || ids.length > 0)
}

function parseRows<T>(value: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(value)) {
    return []
  }
  const rows: T[] = []
  for (const item of value) {
    const parsed = schema.safeParse(item)
    if (parsed.success) {
      rows.push(parsed.data)
    }
  }
  return rows
}

function hasAgentStatusEvent(events: unknown): boolean {
  return parseRows(events, statusEventSchema).some(
    (event) => event.op !== undefined && EVAL_AGENT_OPS.has(event.op)
  )
}

function hasEvalAgentSpawn(details: Record<string, unknown>): boolean {
  return (
    hasAgentStatusEvent(details.statusEvents) ||
    parseRows(details.cells, recordSchema).some((cell) => hasAgentStatusEvent(cell.statusEvents))
  )
}

function recordDaemonState(
  rawDaemon: unknown,
  fallbackId: string | undefined,
  allowOpen: boolean,
  open: string[],
  settled: string[]
): void {
  const parsed = daemonSnapshotSchema.safeParse(rawDaemon)
  const name = parsed.success ? (parsed.data.name ?? parsed.data.key) : undefined
  const key = name ? `service:${name}` : fallbackId ? `service:${fallbackId}` : undefined
  if (!key) {
    return
  }
  const state = parsed.success ? parsed.data.state : undefined
  if (state !== undefined && TERMINAL_SERVICE_STATES.has(state)) {
    settled.push(key)
  } else if (allowOpen) {
    open.push(key)
  }
}

function applyCoordinationDetails(
  source: Record<string, unknown>,
  options: { allowWaitClear: boolean; completed: boolean; input: unknown },
  open: string[],
  settled: string[]
): readonly string[] | undefined {
  const op =
    source.op === 'wait' || source.op === 'cancel' || source.op === 'jobs' ? source.op : undefined
  if (!op) {
    return undefined
  }
  const jobs = parseRows(source.jobs, jobRowSchema)
  const agents = parseRows(source.agents, agentRowSchema)
  const clearsPriorAsync =
    options.allowWaitClear &&
    op === 'wait' &&
    options.completed &&
    source.interrupted !== true &&
    Array.isArray(source.jobs) &&
    jobs.length === source.jobs.length &&
    !hasWaitJobFilter(options.input)

  for (const job of jobs) {
    const key = `async:job:${job.id}`
    if (job.status && TERMINAL_ASYNC_STATES.has(job.status)) {
      settled.push(key)
    } else {
      open.push(key)
    }
  }
  for (const entry of parseRows(source.cancelled, jobRowSchema)) {
    if (entry.status && SETTLED_CANCEL_STATUSES.has(entry.status)) {
      settled.push(`async:job:${entry.id}`, `async:agent:${entry.id}`)
    }
  }
  for (const agent of agents) {
    const key = `async:agent:${agent.id}`
    // 17.0.5 omits `live` (all listed agents are running); 18.0+ sets `live: false` when stale.
    if (agent.live === false) {
      settled.push(key)
    } else {
      open.push(key)
    }
  }
  if (!clearsPriorAsync) {
    return undefined
  }
  return Array.isArray(source.agents) && agents.length === source.agents.length
    ? ['async:job:', 'async:call:', 'async:agent:']
    : ['async:job:', 'async:call:']
}

// Classifies OMP async background jobs so promptRequired live-work checks ignore background progress.
export function ompToolBackgroundState(update: ToolCallUpdate): 'running' | 'settled' | undefined {
  if (typeof update.rawOutput !== 'object' || update.rawOutput === null) {
    return undefined
  }
  const details = detailsEnvelopeSchema.safeParse(update.rawOutput).data?.details
  if (details?.async == null) {
    return undefined
  }
  const parsed = asyncDetailsSchema.safeParse(details.async)
  if (!parsed.success) {
    return undefined
  }
  const { state } = parsed.data
  return state !== undefined && TERMINAL_ASYNC_STATES.has(state) ? 'settled' : 'running'
}

// Tracks OMP background jobs, services, and scans so idle stops spare live work and reap idle sessions.
export function ompToolIdleWork(
  update: ToolCallUpdate,
  tool?: AgentJournalToolCallItem
): AcpIdleWorkChange | undefined {
  const details = detailsEnvelopeSchema.safeParse(update.rawOutput).data?.details
  const input = tool?.input ?? update.rawInput
  const toolName = (tool?.name ?? update.name ?? update.title ?? '').toLowerCase()
  const open: string[] = []
  const settled: string[] = []
  let clearPrefixes: readonly string[] | undefined
  let asyncType: string | undefined

  if (details?.async != null) {
    const parsed = asyncDetailsSchema.safeParse(details.async)
    const state = parsed.success ? parsed.data.state : undefined
    const jobId = parsed.success ? parsed.data.jobId : undefined
    asyncType = parsed.success ? parsed.data.type : undefined
    const callKey = `async:call:${update.toolCallId}`
    const jobKey = jobId ? `async:job:${jobId}` : undefined
    if (state !== undefined && TERMINAL_ASYNC_STATES.has(state)) {
      settled.push(callKey)
      if (jobKey) {
        settled.push(jobKey)
      }
    } else if (jobKey) {
      open.push(jobKey)
      // Batch `task` calls publish only the primary jobId; keep the call key until all spawns settle.
      if (Array.isArray(details.progress) && details.progress.length > 1) {
        open.push(callKey)
      }
    } else {
      open.push(callKey)
    }
  } else if (update.status === 'completed' && ompAsyncInputSchema.safeParse(input).success) {
    open.push(`async:call:${update.toolCallId}`)
  }

  if (details) {
    // OMP 19.4.8 drops `write agent://<id>` from ACP, so subagent sessions stay fail-closed.
    const isTask = /^task(?:$|[:\s(])/.test(toolName)
    const hasTaskResults =
      Array.isArray(details.results) &&
      (isTask || typeof details.projectAgentsDir === 'string' || details.projectAgentsDir === null)
    if (
      asyncType === 'task' ||
      hasTaskResults ||
      (isTask && Array.isArray(details.progress)) ||
      hasEvalAgentSpawn(details)
    ) {
      open.push('agent-registry')
    }
    clearPrefixes = applyCoordinationDetails(
      details,
      { allowWaitClear: true, completed: update.status === 'completed', input },
      open,
      settled
    )
    if (details.service != null) {
      recordDaemonState(details.service, update.toolCallId, true, open, settled)
    }
    if (details.daemon != null) {
      const startsService = details.op === 'start' || details.op === 'restart'
      recordDaemonState(
        details.daemon,
        startsService ? update.toolCallId : undefined,
        startsService,
        open,
        settled
      )
    }
    const proc = recordSchema.safeParse(details.proc).data
    if (proc) {
      applyCoordinationDetails(
        proc,
        { allowWaitClear: false, completed: update.status === 'completed', input },
        open,
        settled
      )
      if (proc.daemon != null) {
        recordDaemonState(proc.daemon, undefined, false, open, settled)
      }
      if (proc.job != null) {
        const job = jobRowSchema.safeParse(proc.job).data
        if (job?.status && TERMINAL_ASYNC_STATES.has(job.status)) {
          settled.push(`async:job:${job.id}`)
        }
      }
      if (proc.op !== 'cancel') {
        for (const agent of parseRows(proc.agents, agentRowSchema)) {
          if (agent.live === false) {
            settled.push(`async:agent:${agent.id}`)
          }
        }
      }
    }
    if (details.operation != null) {
      const parsed = operationDetailsSchema.safeParse(details.operation)
      if (parsed.success) {
        const key = `operation:${parsed.data.operationId}`
        if (parsed.data.phase !== undefined && TERMINAL_OPERATION_STATES.has(parsed.data.phase)) {
          settled.push(key)
        } else {
          open.push(key)
        }
      }
    }
  }

  if (clearPrefixes === undefined && open.length === 0 && settled.length === 0) {
    return undefined
  }
  return {
    ...(clearPrefixes === undefined ? {} : { clearPrefixes }),
    ...(open.length === 0 ? {} : { open }),
    ...(settled.length === 0 ? {} : { settled })
  }
}
