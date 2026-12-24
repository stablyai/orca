import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import type { WorkerReportOutcome } from '../../../main/runtime/orchestration/db/orchestration-records'
import { RuntimeClientError } from '../../runtime/connection/types'

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\p{L}\p{N}_.:-]+$/u)
const scalar = z.union([z.boolean(), z.int(), z.string().max(4096)])
// z.record drops __proto__, which could make different inputs compare equal.
const input = z
  .unknown()
  .refine(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      !Object.hasOwn(value, '__proto__') &&
      Object.keys(value).length <= 64,
    'Expected an input object with up to 64 fields and no __proto__ key'
  )
  .pipe(z.record(id, scalar))
const boundedRows = z
  .unknown()
  .refine((value) => Array.isArray(value) && value.length <= 1000, 'Expected up to 1000 rows')
const caseKey = { id, input }
const suiteKey = { version: z.literal(1), suiteId: id }
const suiteSchema = z.strictObject({
  ...suiteKey,
  cases: boundedRows.pipe(
    z
      .array(z.strictObject({ ...caseKey, expected: scalar, heldOut: z.boolean().default(false) }))
      .min(1)
  )
})
const observation = z.union([
  z.strictObject({ ...caseKey, actual: scalar.nullable() }),
  z.strictObject({ ...caseKey, error: z.string().trim().min(1).max(4096) })
])
const workerOutcome: z.ZodType<WorkerReportOutcome> = z.enum(['succeeded', 'failed'])
const attempt = z.object({ runId: id, taskId: id, dispatchId: id })
const captureSchema = z.strictObject({
  ...suiteKey,
  ...attempt.shape,
  workerOutcome: workerOutcome.nullable(),
  observations: boundedRows.pipe(z.array(observation))
})

type Case = z.infer<typeof suiteSchema>['cases'][number]
type Observation = z.infer<typeof observation>
export type EvalEvidence = {
  verdict: 'passed' | 'failed' | 'missing' | 'error'
  actual?: Case['expected']
  error?: string
}

function parse<T>(schema: z.ZodType<T>, data: unknown, flag: string): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue.path.map((part) => String(part).replace(/[^a-z0-9_-]/gi, '?')).join('.')
    const detail = `${path.slice(0, 128) || 'root'}: ${issue.code}`
    throw new RuntimeClientError('invalid_argument', `Invalid --${flag} at ${detail}`)
  }
  return parsed.data
}

function indexById<T extends { id: string }>(rows: T[], flag: string): Map<string, T> {
  const index = new Map<string, T>()
  for (const row of rows) {
    if (index.has(row.id)) {
      throw new RuntimeClientError('invalid_argument', `Duplicate case ${row.id} in --${flag}`)
    }
    index.set(row.id, row)
  }
  return index
}

function grade(expected: Case['expected'], row: Observation | undefined): EvalEvidence {
  if (!row) {
    return { verdict: 'missing' }
  }
  if ('error' in row) {
    return { verdict: 'error', error: row.error }
  }
  if (row.actual === null) {
    return { verdict: 'missing' }
  }
  return { verdict: expected === row.actual ? 'passed' : 'failed', actual: row.actual }
}

function summarize(rows: EvalEvidence[]) {
  const counts = { total: rows.length, passed: 0, failed: 0, missing: 0, error: 0 }
  for (const row of rows) {
    counts[row.verdict]++
  }
  return counts
}

function score(
  suiteId: string,
  cases: Map<string, Case>,
  data: unknown,
  flag: 'observations' | 'baseline'
) {
  const { observations, ...source } = parse(captureSchema, data, flag)
  if (source.suiteId !== suiteId) {
    throw new RuntimeClientError('invalid_argument', `--${flag} must use suiteId ${suiteId}`)
  }
  const byId = indexById(observations, flag)
  for (const row of observations) {
    const test = cases.get(row.id)
    if (!test || !isDeepStrictEqual(test.input, row.input)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown case or mismatched input for ${row.id} in --${flag}`
      )
    }
  }
  // Only the suite defines the denominator and order, even when a capture is empty.
  const rows = Array.from(cases.values(), (test) => ({
    ...test,
    ...grade(test.expected, byId.get(test.id))
  }))
  const summary = summarize(rows)
  const heldOut = summarize(rows.filter((row) => row.heldOut))
  const complete = summary.passed === summary.total
  const acceptance = summary.failed ? 'failed' : complete ? 'passed' : 'incomplete'
  return { header: { ...source, acceptance, summary, heldOut }, rows }
}

export type EvalScore = ReturnType<typeof score>['header']

type Attempt = z.infer<typeof attempt>

function selectCapture(data: unknown, target?: Attempt) {
  const byDispatch = new Map<string, unknown>()
  if (!target) {
    if (Array.isArray(data)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'An array requires --run, --task-id and --dispatch-id'
      )
    }
    return { selected: data, byDispatch }
  }
  const rows = parse(
    boundedRows.pipe(z.array(z.unknown())),
    Array.isArray(data) ? data : [data],
    'observations'
  )
  let selected: unknown
  for (const row of rows) {
    const key = parse(attempt, row, 'observations')
    if (byDispatch.has(key.dispatchId)) {
      throw new RuntimeClientError('invalid_argument', 'Duplicate Dispatch in --observations')
    }
    byDispatch.set(key.dispatchId, row)
    if (isDeepStrictEqual(key, target)) {
      selected = row
    }
  }
  if (!selected) {
    throw new RuntimeClientError(
      'invalid_argument',
      'No matching Run, Task and Dispatch in --observations'
    )
  }
  return { selected, byDispatch }
}

export function replayEval(
  suite: unknown,
  observations: unknown,
  baseline?: unknown,
  options: { target?: Attempt; allowCrossTask?: boolean } = {}
) {
  const { suiteId, cases } = parse(suiteSchema, suite, 'suite')
  const index = indexById(cases, 'suite')
  const { selected, byDispatch } = selectCapture(observations, options.target)
  const current = score(suiteId, index, selected, 'observations')
  const previous = baseline === undefined ? undefined : score(suiteId, index, baseline, 'baseline')
  if (previous) {
    const { runId, taskId, dispatchId } = previous.header
    if (dispatchId === current.header.dispatchId) {
      throw new RuntimeClientError('invalid_argument', '--baseline must be a different Dispatch')
    }
    const copy = byDispatch.get(dispatchId)
    if (copy && !isDeepStrictEqual(score(suiteId, index, copy, 'observations'), previous)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Conflicting baseline Dispatch in --observations'
      )
    }
    if (
      !options.allowCrossTask &&
      (runId !== current.header.runId || taskId !== current.header.taskId)
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Comparing different Runs or Tasks requires --allow-cross-task'
      )
    }
  }
  const changes = { gained: 0, lost: 0 }
  const compared = current.rows.map((row, i) => {
    const before = previous?.rows[i]
    if (!before) {
      return { ...row, baseline: undefined }
    }
    const { verdict, actual, error } = before
    if (row.verdict === 'passed' && verdict !== 'passed') {
      changes.gained++
    }
    if (row.verdict !== 'passed' && verdict === 'passed') {
      changes.lost++
    }
    return { ...row, baseline: { verdict, actual, error } }
  })
  return {
    ...current.header,
    baseline: previous?.header,
    changes: previous ? changes : undefined,
    cases: compared
  }
}
