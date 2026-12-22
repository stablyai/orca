import { describe, expect, it } from 'vitest'
import { compactDispatchPromptForStatus } from '../../../../../shared/orchestration/workers/orca-dispatch-status-prompt'
import { buildDispatchPreamble, type PreambleParams } from './worker-dispatch-preamble'

function brief(n: number, overrides: Partial<PreambleParams> = {}): PreambleParams {
  return {
    configured: { model: `model-${n}x`, effort: `effort-${n}x` },
    taskId: `task_${n}abc`,
    dispatchId: `ctx_${n}def`,
    taskSpec: `Fix flaky test number ${n} in the payments service.`,
    coordinatorHandle: `orca_session_id:coordinator-${n}`,
    workerHandle: `orca_session_id:worker-${n}`,
    canDispatchSubWorkers: true,
    baseDrift: { base: `origin/release-${n}`, behind: n, recentSubjects: [`subject ${n}`] },
    ...overrides
  }
}

function dispatchValues(params: PreambleParams): string[] {
  return [
    params.taskId,
    params.dispatchId,
    params.taskSpec,
    params.coordinatorHandle,
    params.workerHandle,
    params.baseDrift?.base ?? '',
    ...Object.values(params.configured ?? {})
  ]
}

function sharedPrefix(a: string, b: string): string {
  let i = 0
  while (i < a.length && a[i] === b[i]) {
    i++
  }
  return a.slice(0, i)
}

describe('dispatch preamble stable prefix', () => {
  it.each<[string, Partial<PreambleParams>, Partial<PreambleParams>]>([
    ['chat', {}, {}],
    ['terminal', { workerHandle: 'term_worker' }, { workerHandle: 'term_other_worker' }],
    [
      'bare-shell terminal',
      { workerHandle: 'term_worker', workerKind: 'bare-shell' },
      { workerHandle: 'term_other_worker', workerKind: 'bare-shell' }
    ]
  ])('puts the shared rules before every per-dispatch value for a %s worker', (_name, a, b) => {
    const first = brief(1, a)
    const second = brief(2, b)
    const prefix = sharedPrefix(buildDispatchPreamble(first), buildDispatchPreamble(second))

    expect(prefix).toContain('Do only this task, yourself')
    expect(prefix).toContain('=== AFTER YOU SEND worker_done ===')
    for (const value of [...dispatchValues(first), ...dispatchValues(second)]) {
      expect(prefix).not.toContain(value)
    }
  })

  it('keeps every per-dispatch value after the shared rules', () => {
    const params = brief(3)
    const preamble = buildDispatchPreamble(params)
    const rulesEnd = preamble.indexOf('=== THIS DISPATCH ===')

    expect(rulesEnd).toBeGreaterThan(preamble.indexOf('=== AFTER YOU SEND worker_done ==='))
    for (const value of dispatchValues(params)) {
      expect(preamble.indexOf(value)).toBeGreaterThan(rulesEnd)
    }
    expect(preamble).toContain(`Your task ID is: ${params.taskId}`)
    expect(preamble).toContain(`Configured model=model-3x effort=effort-3x.`)
    expect(preamble.endsWith(`=== TASK ===\n${params.taskSpec}`)).toBe(true)
  })

  it('still reads as a dispatch prompt in agent status rows', () => {
    const params = brief(4)
    const status = compactDispatchPromptForStatus(buildDispatchPreamble(params), 200, (value) =>
      value.replace(/\s+/g, ' ').trim()
    )

    expect(status).toBe(
      `You are working inside Orca, a multi-agent IDE. Your task ID is: ${params.taskId} === TASK === ${params.taskSpec}`
    )
  })
})
