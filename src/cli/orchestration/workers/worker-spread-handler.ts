import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { HandlerContext } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { getOptionalNonNegativeIntegerFlag, getOptionalStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { formatPlacementExplanation } from '../../../shared/orchestration/hosts/host-placement-explain'
import { parseSizeMib } from '../../../shared/orchestration/hosts/host-resources-contract'
import type { SpreadAssignment } from '../../../shared/orchestration/hosts/spread-planner'
import { errorMessage } from '../../../shared/errors/error-message'

type Params = Record<string, unknown>
type Plan = { on: string; sweptAt: string; assignments: SpreadAssignment[]; notes: string[] }
type Outcome = { index: number; host?: string; dispatchId?: string; note?: string; error?: string }

const MAX_TASKS = 64
// Placement fields of a task the plan reads; the rest of its start stays here.
const PLAN_FIELDS = [
  'weight',
  'profile',
  'ramMib',
  'diskMib',
  'needs',
  'agent',
  'repo',
  'account'
] as const

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** A --tasks-file entry: worker-start's params, with ram/disk as sizes ("8g"). */
function taskFromEntry(base: Params, entry: unknown, n: number): Params {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw invalid(`--tasks-file entry ${n + 1} is not an object.`)
  }
  const { ram, disk, ...rest }: Record<string, unknown> = Object.fromEntries(Object.entries(entry))
  const size = (value: unknown, what: string) => {
    const mib = typeof value === 'string' ? parseSizeMib(value) : null
    if (mib === null) {
      throw invalid(`--tasks-file entry ${n + 1}: ${what} needs a size such as 8g.`)
    }
    return mib
  }
  const task: Params = { ...base, ...rest }
  if (typeof task.spec !== 'string' && typeof task.task !== 'string') {
    throw invalid(`--tasks-file entry ${n + 1} needs a spec (or a task id).`)
  }
  return {
    ...task,
    ...(ram === undefined ? {} : { ramMib: size(ram, 'ram') }),
    ...(disk === undefined ? {} : { diskMib: size(disk, 'disk') })
  }
}

async function readTasks(ctx: HandlerContext, base: Params): Promise<Params[]> {
  const file = getOptionalStringFlag(ctx.flags, 'tasks-file')
  if (file !== undefined) {
    const text = file === '-' ? await readStdin() : await readFile(resolve(ctx.cwd, file), 'utf8')
    let entries: unknown
    try {
      entries = JSON.parse(text)
    } catch {
      throw invalid('--tasks-file must be a JSON array of worker-start objects.')
    }
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_TASKS) {
      throw invalid(`--tasks-file must be a JSON array of 1 to ${MAX_TASKS} objects.`)
    }
    return entries.map((entry, n) => taskFromEntry(base, entry, n))
  }
  const count = getOptionalNonNegativeIntegerFlag(ctx.flags, 'count') ?? 1
  if (count < 1 || count > MAX_TASKS) {
    throw invalid(`--count must be 1 to ${MAX_TASKS}.`)
  }
  if (count > 1 && typeof base.task === 'string') {
    throw invalid('--count starts several workers, each on a new Task: use --spec, not --task.')
  }
  return Array.from({ length: count }, () => base)
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function planLines(plan: Plan): string[] {
  const lines = [`Spread --on ${plan.on} (fleet swept at ${plan.sweptAt}):`]
  for (const a of plan.assignments) {
    lines.push(
      a.ok
        ? `#${a.index + 1} → ${a.name}${a.account ? ` (account ${a.account})` : ''}`
        : `#${a.index + 1} ✗ ${a.reason}`
    )
    lines.push(
      ...formatPlacementExplanation(a.explanation)
        .slice(1)
        .map((l) => `  ${l}`)
    )
  }
  return [...lines, ...plan.notes.map((note) => `Note: ${note}`)]
}

/** The start for one planned task: its pick (re-checked when it runs), or a wait for room. */
function startParams(
  task: Params,
  a: SpreadAssignment,
  plan: Plan,
  queueMs: number
): Params | null {
  const { on: _on, ...rest } = task
  if (a.ok) {
    return {
      ...rest,
      on: a.on,
      ...(a.prefer ? { prefer: a.prefer } : {}),
      ...(a.account ? { account: a.account } : {})
    }
  }
  return queueMs > 0 ? { ...rest, on: plan.on, queueMs } : null
}

/**
 * `worker-start --spread <here|vms|k8s|all|selector>` with --count or --tasks-file: one fresh
 * sweep and plan on the coordinator, printed with each task's reasons (all of --explain), then
 * every planned start at once. Each start re-checks its pick in the coordinator's serialized
 * placement step and takes the next best host when it no longer fits; a task the plan refused
 * fails at once, or with --queue-ms waits for room like any start.
 */
export async function runWorkerSpread(
  ctx: HandlerContext,
  base: Params,
  wakeNote: string | null
): Promise<void> {
  const { flags, client, json } = ctx
  const spread = getOptionalStringFlag(flags, 'spread')
  if (!spread) {
    throw invalid('--spread needs here, vms, k8s, all or a selector.')
  }
  if (typeof base.with === 'string') {
    throw invalid("--with places an agent on its worker's host; it does not spread. Give one.")
  }
  if (typeof base.on === 'string') {
    throw invalid('--spread and --on choose hosts two ways; give one.')
  }
  const tasks = await readTasks(ctx, base)
  const planned = await client.call<Plan>('orchestration.spreadPlan', {
    spread,
    tasks: tasks.map((t) =>
      Object.fromEntries(PLAN_FIELDS.flatMap((f) => (t[f] === undefined ? [] : [[f, t[f]]])))
    )
  })
  const plan = planned.result
  if (flags.has('explain')) {
    printResult(planned, json, (p) => planLines(p).join('\n'))
    return
  }
  if (!json) {
    process.stderr.write(`${planLines(plan).join('\n')}\n`)
  }
  const queueMs = typeof base.queueMs === 'number' ? base.queueMs : 0
  // Each start is its own request; one --retry-request would make them all one start.
  const startFlags = new Map([...flags].filter(([name]) => name !== 'retry-request'))
  const outcomes: Outcome[] = await Promise.all(
    plan.assignments.map(async (a): Promise<Outcome> => {
      const params = startParams(tasks[a.index], a, plan, queueMs)
      if (!params) {
        return { index: a.index, error: a.ok ? 'not started' : a.reason }
      }
      try {
        const { result } = await callOrchestrationMutation<{
          dispatchId?: string
          placement?: { chosen?: { name: string } | null; note?: string }
        }>(client, startFlags, 'orchestration.workerStart', params)
        return {
          index: a.index,
          dispatchId: result.dispatchId,
          host: result.placement?.chosen?.name ?? (a.ok ? a.name : undefined),
          ...(result.placement?.note ? { note: result.placement.note } : {})
        }
      } catch (error) {
        return { index: a.index, error: errorMessage(error) }
      }
    })
  )
  if (wakeNote) {
    process.stderr.write(`${wakeNote}\n`)
  }
  if (outcomes.some((o) => o.error)) {
    process.exitCode = 1
  }
  printResult({ ...planned, result: { plan, starts: outcomes } }, json, () =>
    outcomes
      .map((o) =>
        o.error
          ? `#${o.index + 1} not started: ${o.error}`
          : `#${o.index + 1} started ${o.dispatchId ?? ''} on ${o.host ?? '?'}${o.note ? ` (${o.note})` : ''}`
      )
      .join('\n')
  )
}
