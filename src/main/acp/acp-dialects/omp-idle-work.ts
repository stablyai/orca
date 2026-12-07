import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpIdleWorkChange } from './acp-dialect'

const TERMINAL_ASYNC_STATES = new Set(['completed', 'failed', 'cancelled'])
const TERMINAL_SERVICE_STATES = new Set(['exited', 'failed', 'stopped', 'crashed', 'killed'])
const TERMINAL_OPERATION_STATES = new Set(['completed', 'failed', 'cancelled', 'aborted', 'error'])
const SETTLED_CANCEL_STATUSES = new Set(['cancelled', 'already_completed', 'not_found'])

const detailsEnvelopeSchema = lazyZodSchema(() =>
  z.looseObject({ details: z.looseObject({}).optional() })
)
const asyncDetailsSchema = lazyZodSchema(() =>
  z.looseObject({ state: z.string().optional(), jobId: z.string().min(1).optional() })
)
const serviceDetailsSchema = lazyZodSchema(() =>
  z.looseObject({ name: z.string().trim().min(1).optional(), state: z.string().optional() })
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
const asyncInputSchema = lazyZodSchema(() => z.looseObject({ async: z.literal(true) }))
const filteredWaitInputSchema = lazyZodSchema(() =>
  z.object({
    id: z.unknown().optional(),
    ids: z.unknown().optional(),
    jobId: z.unknown().optional(),
    job_id: z.unknown().optional(),
    jobIds: z.unknown().optional(),
    job_ids: z.unknown().optional()
  })
)

function hasWaitJobFilter(input: unknown): boolean {
  const parsed = filteredWaitInputSchema.safeParse(input)
  return (
    parsed.success &&
    Object.values(parsed.data).some((value) => value !== undefined && value !== null)
  )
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

/**
 * Tracks OMP background work (`details.async` jobs/subagents, `details.service` daemons,
 * `details.operation` background scans) from live tool updates so idle eviction preserves sessions
 * with unconfirmed background work while reaping idle sessions that have none.
 */
export function ompToolIdleWork(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem
): AcpIdleWorkChange | undefined {
  const details = detailsEnvelopeSchema.safeParse(update.rawOutput).data?.details
  const open: string[] = []
  const settled: string[] = []
  let clearPrefix: string | undefined

  if (details?.async != null) {
    const parsed = asyncDetailsSchema.safeParse(details.async)
    const state = parsed.success ? parsed.data.state : undefined
    const jobId = parsed.success ? parsed.data.jobId : undefined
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
  } else if (update.status === 'completed' && asyncInputSchema.safeParse(tool.input).success) {
    open.push(`async:call:${update.toolCallId}`)
  }

  const op = details?.op === 'wait' || details?.op === 'cancel' ? details.op : undefined
  if (op) {
    const jobs = parseRows(details?.jobs, jobRowSchema)
    const agents = parseRows(details?.agents, agentRowSchema)
    if (
      op === 'wait' &&
      update.status === 'completed' &&
      details?.interrupted !== true &&
      Array.isArray(details?.jobs) &&
      jobs.length === details.jobs.length &&
      !hasWaitJobFilter(tool.input)
    ) {
      // A completed, unfiltered OMP `wait` snapshots every owned job; replace prior async entries with it.
      clearPrefix = 'async:'
      for (const job of jobs) {
        if (!job.status || !TERMINAL_ASYNC_STATES.has(job.status)) {
          open.push(`async:job:${job.id}`)
        }
      }
      for (const agent of agents) {
        if (agent.live === true) {
          open.push(`async:agent:${agent.id}`)
        }
      }
    } else {
      for (const job of jobs) {
        const key = `async:job:${job.id}`
        if (job.status && TERMINAL_ASYNC_STATES.has(job.status)) {
          settled.push(key)
        } else {
          open.push(key)
        }
      }
      for (const entry of parseRows(details?.cancelled, jobRowSchema)) {
        if (entry.status && SETTLED_CANCEL_STATUSES.has(entry.status)) {
          settled.push(`async:job:${entry.id}`)
        }
      }
      for (const agent of agents) {
        const key = `async:agent:${agent.id}`
        if (agent.live === true) {
          open.push(key)
        } else if (agent.live === false) {
          settled.push(key)
        }
      }
    }
  }

  if (details?.service != null) {
    const parsed = serviceDetailsSchema.safeParse(details.service)
    const key = `service:${parsed.success && parsed.data.name ? parsed.data.name : update.toolCallId}`
    const state = parsed.success ? parsed.data.state : undefined
    if (state !== undefined && TERMINAL_SERVICE_STATES.has(state)) {
      settled.push(key)
    } else {
      open.push(key)
    }
  }

  if (details?.operation != null) {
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

  if (clearPrefix === undefined && open.length === 0 && settled.length === 0) {
    return undefined
  }
  return {
    ...(clearPrefix === undefined ? {} : { clearPrefix }),
    ...(open.length === 0 ? {} : { open }),
    ...(settled.length === 0 ? {} : { settled })
  }
}
