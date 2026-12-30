import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type {
  PipelineGateCheck,
  PipelineGateRequest
} from '#shared/pipelines/pipeline-gate-request'
import type { PipelineStageRow } from './store/pipeline-store-protocol'

type GateStage = Extract<PipelineDefinition['stages'][number], { type: 'gate' }>

const EXIT_CODE = /^stages\.([a-zA-Z][a-zA-Z0-9_-]*)\.exitCode(?:\s*(==|!=)\s*(-?\d+))?$/

function parsedResult(row: PipelineStageRow | undefined): Record<string, unknown> | null {
  if (!row?.result) {
    return null
  }
  try {
    const value: unknown = JSON.parse(row.result)
    return value && typeof value === 'object' ? { ...value } : null
  } catch {
    return null
  }
}

/** A bare `exitCode` means success; a skipped or unfinished command passes no check. */
function exitCodeCheck(expression: string, latest: PipelineStageRow[]): boolean {
  const match = EXIT_CODE.exec(expression)
  if (!match) {
    throw new Error(`Gate expression is not executable yet: ${expression}`)
  }
  const [, stageId, operator = '==', expected = '0'] = match
  const row = latest.find((candidate) => candidate.stage_id === stageId)
  const code = row?.status === 'completed' ? parsedResult(row)?.code : undefined
  if (typeof code !== 'number') {
    return false
  }
  return operator === '==' ? code === Number(expected) : code !== Number(expected)
}

export function evaluateGate(spec: GateStage, latest: PipelineStageRow[]): PipelineGateCheck[] {
  return spec.auto.map((expression) => ({
    expression,
    passed: exitCodeCheck(expression, latest)
  }))
}

export function recordedGateResult(stage: PipelineStageRow): Record<string, unknown> {
  return parsedResult(stage) ?? {}
}

/** The desktop prompt for a waiting gate; `checks` defaults to the ones it recorded. */
export function pipelineGateRequest(
  runId: string,
  definition: PipelineDefinition,
  stage: PipelineStageRow,
  checks?: PipelineGateCheck[]
): PipelineGateRequest {
  const recorded = recordedGateResult(stage).checks
  return {
    type: 'pipelineGateRequested',
    runId,
    pipelineId: definition.id,
    pipelineName: definition.name,
    stageId: stage.stage_id,
    attempt: stage.attempt,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluate() records PipelineGateCheck[] as `checks`.
    checks: checks ?? (Array.isArray(recorded) ? (recorded as PipelineGateCheck[]) : [])
  }
}

/** Whether a person decides this gate, given its automatic result. */
export function gateNeedsPerson(spec: GateStage, passed: boolean): boolean {
  return spec.manual.when === 'always' || (spec.manual.when === 'auto-failed' && !passed)
}

export function isExecutableGateExpression(expression: string): boolean {
  return EXIT_CODE.test(expression)
}

const DETAIL_CHARS = 6_000

function tail(text: unknown): string {
  const value = typeof text === 'string' ? text.trimEnd() : ''
  return value.length > DETAIL_CHARS ? `…${value.slice(-DETAIL_CHARS)}` : value
}

/** What went wrong in `row`, for the agent asked to fix it. */
export function describeStageFailure(row: PipelineStageRow, taskResult: string | null): string {
  const result = parsedResult(row)
  if (row.kind === 'command' && result) {
    const lines = [
      result.timedOut === true ? 'The command timed out.' : `Exit code: ${String(result.code)}`
    ]
    for (const stream of ['stderr', 'stdout'] as const) {
      const text = tail(result[stream])
      if (text) {
        lines.push(`${stream}:\n${text}`)
      }
    }
    if (typeof result.error === 'string') {
      lines.push(result.error)
    }
    return lines.join('\n\n')
  }
  if (row.kind === 'gate' && result) {
    const checks = Array.isArray(result.checks) ? result.checks : []
    const failed = checks
      .filter((check: PipelineGateCheck) => !check.passed)
      .map((check: PipelineGateCheck) => `Failed check: ${check.expression}`)
    const note = typeof result.note === 'string' && result.note ? [`Reviewer: ${result.note}`] : []
    return [
      result.decision === 'rejected' ? 'A person rejected this gate.' : 'The gate did not pass.',
      ...failed,
      ...note
    ].join('\n')
  }
  return tail(taskResult ?? (typeof result?.reason === 'string' ? result.reason : 'No details'))
}
