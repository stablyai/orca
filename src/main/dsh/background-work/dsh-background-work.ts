import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BoundedMap } from '#shared/collections/bounded-map'
import { DshWorkReport } from '../../acp/acp-dialects/dsh-work-reports'
import { DSH_END_STATES, type DshLogRecord } from './dsh-session-log-tail'
import { DshWorkflowRuns } from './dsh-workflow-runs'

function workRecord<T extends string, D extends z.ZodRawShape>(type: T, data: D) {
  return z.object({ type: z.literal(type), time: z.number(), data: z.object(data) })
}

const recordSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    workRecord('tool/call', { callId: z.string() }),
    workRecord('job/registered', {
      jobId: z.string(),
      kind: z.string(),
      label: z.string(),
      startedAt: z.number(),
      toolCall: z.object({ callId: z.string() }).optional()
    }),
    workRecord('job/settled', {
      jobId: z.string(),
      finishedAt: z.number(),
      status: z.enum(['completed', 'killed', 'failed']),
      detail: z.string().optional()
    }),
    workRecord('subagent/catalog', { childId: z.string(), label: z.string().optional() }),
    workRecord('tool-workflow/run-start', { runId: z.string(), name: z.string() }),
    workRecord('tool-workflow/agent-start', {
      runId: z.string(),
      seq: z.number().int().nonnegative(),
      label: z.string(),
      phase: z.string().optional(),
      childId: z.string().optional()
    }),
    workRecord('tool-workflow/agent-end', {
      runId: z.string(),
      seq: z.number(),
      outcome: z.string()
    }),
    workRecord('tool-workflow/run-end', { runId: z.string(), stopReason: z.string() }),
    workRecord('goal/change', {
      createdAt: z.number().optional(),
      goal: z
        .object({
          id: z.string().min(1),
          objective: z.string().trim().min(1),
          phase: z.enum(['active', 'paused', 'blocked', 'complete'])
        })
        .nullish()
    })
  ])
)

/** The newest ones; no chat runs more at a time. */
export const MAX_CHILDREN = 64

const WORK_RECORD = /"type":"(?:job\/|subagent\/catalog"|tool-workflow\/|goal\/change")/
const RUNS_IN_BACKGROUND = /\\"run_in_background\\":\s*true/

/** Cheap enough for every line of a long log. */
export function isDshWorkRecord(line: string): boolean {
  return (
    WORK_RECORD.test(line) || (line.includes('"type":"tool/call"') && RUNS_IN_BACKGROUND.test(line))
  )
}

/** The background work one DeepSeek Harness session's log describes, as chat updates. */
export class DshBackgroundWork {
  private readonly runs = new DshWorkflowRuns()
  private readonly jobs = new Set<string>()
  /** Every command registers as a job; only these keep running after their call. */
  private readonly backgroundCalls = new BoundedMap<string, true>({ maxEntries: 256 })
  /** Workflow agents are listed as subagents too, just before the run names them. */
  private readonly unclaimed = new BoundedMap<string, { label?: string; waited: boolean }>({
    maxEntries: MAX_CHILDREN
  })
  private goalActive = false
  /** The record being folded is history: it sets the state and is not reported. */
  private silent = false

  constructor(
    private readonly emit: (report: DshWorkReport) => void,
    private readonly startChild: (childId: string, label?: string) => void,
    /** Records before `since` are history; `running` when this process may still work on them. */
    private readonly earlier: { since: number; running: boolean }
  ) {}

  get running(): boolean {
    return this.jobs.size > 0 || this.runs.size > 0 || this.unclaimed.size > 0
  }

  get hasGoal(): boolean {
    return this.goalActive
  }

  apply(value: DshLogRecord): void {
    const record = recordSchema.safeParse(value).data
    this.silent = value.time < this.earlier.since
    if (record && (!this.silent || this.earlier.running)) {
      this.applyRecord(record)
      if (this.silent) {
        this.runs.forget()
      }
    }
  }

  /** What one read leaves to say once, whatever number of records it had. */
  settle(): void {
    this.reportChildren()
    this.runs.take().forEach((workflow) => this.emit(new DshWorkReport({ workflow })))
  }

  private applyRecord(record: z.infer<typeof recordSchema>): void {
    switch (record.type) {
      case 'tool/call':
        this.backgroundCalls.set(record.data.callId, true)
        return
      case 'job/registered': {
        const { jobId, kind, label, startedAt, toolCall } = record.data
        // A background workflow reports itself as a run.
        if (kind === 'workflow' || !toolCall || !this.backgroundCalls.has(toolCall.callId)) {
          return
        }
        this.jobs.add(jobId)
        this.report({
          backgroundTasks: [
            {
              taskId: jobId,
              kind: 'command',
              label,
              state: 'working',
              startedAt,
              parentToolUseId: toolCall.callId
            }
          ]
        })
        return
      }
      case 'job/settled': {
        const { jobId, status, detail, finishedAt } = record.data
        if (this.jobs.delete(jobId)) {
          const failed = status === 'failed' || /^exit code: [1-9]/.test(detail ?? '')
          this.report({
            backgroundTasks: [
              {
                taskId: jobId,
                state: status === 'killed' ? 'idle' : failed ? 'blocked' : 'done',
                settledAt: finishedAt,
                ...(failed && detail ? { error: detail } : {})
              }
            ]
          })
        }
        return
      }
      case 'subagent/catalog':
        this.unclaimed.set(record.data.childId, { label: record.data.label, waited: false })
        return
      case 'tool-workflow/run-start':
        this.runs.start(record.data.runId, record.data.name)
        return
      case 'tool-workflow/agent-start': {
        const { runId, seq, label, phase, childId } = record.data
        this.runs.agentStarted(runId, seq, label, phase)
        if (childId) {
          this.unclaimed.delete(childId)
        }
        return
      }
      case 'tool-workflow/agent-end':
        this.runs.agentEnded(
          record.data.runId,
          record.data.seq,
          record.data.outcome === 'completed'
        )
        return
      case 'tool-workflow/run-end': {
        const { runId, stopReason } = record.data
        this.runs.end(runId, DSH_END_STATES[stopReason] ?? 'failed')
        return
      }
      case 'goal/change': {
        const { goal, createdAt = record.time } = record.data
        this.goalActive = goal?.phase === 'active'
        this.report({
          threadGoal: {
            goal: goal
              ? {
                  id: goal.id,
                  objective: goal.objective,
                  status: goal.phase,
                  tokenBudget: null,
                  tokensUsed: 0,
                  timeUsedSeconds: Math.max(0, Math.round((record.time - createdAt) / 1000))
                }
              : null
          }
        })
      }
    }
  }

  private reportChildren(): void {
    for (const [childId, child] of this.unclaimed.entries()) {
      if (this.runs.size > 0 && !child.waited) {
        child.waited = true
      } else {
        this.unclaimed.delete(childId)
        this.startChild(childId, child.label)
      }
    }
  }

  private report(work: DshWorkReport['work']): void {
    if (!this.silent) {
      this.emit(new DshWorkReport(work))
    }
  }
}
