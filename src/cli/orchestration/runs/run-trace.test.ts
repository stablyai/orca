import { expect, test } from 'vitest'
import { encodeRunTrace } from './run-trace'
import { runTraceError } from './run-trace-error'

function retryFixture() {
  const runId = 'run_000000000001'
  const first = {
    taskId: 'task_000000000002',
    taskStatus: 'completed',
    dispatchId: 'ctx_000000000003',
    dispatchStatus: 'failed',
    workerState: 'failed',
    creator: null,
    followUpOf: null,
    retryOf: null,
    startMs: 1700000000000,
    endMs: 1700000000123,
    startRounded: false,
    endRounded: false,
    lastFailure: 'private command'
  }
  const retry = {
    ...first,
    dispatchId: 'ctx_000000000004',
    dispatchStatus: 'completed',
    workerState: 'succeeded',
    retryOf: first.dispatchId,
    startMs: 1700000000200,
    endMs: 1700000000300
  }
  const snapshot = {
    runId,
    active: false,
    activeCount: 0,
    retained: 2,
    incomplete: false,
    removed: false,
    remote: false,
    objective: 'private prompt',
    attempts: [first, retry]
  }
  return { runId, first, retry, snapshot }
}

test('a retry links to the failed attempt without exporting raw IDs or host-supplied text', () => {
  const { runId, first, retry, snapshot } = retryFixture()
  const trace = encodeRunTrace(runId, snapshot)
  const spans = trace.resourceSpans[0].scopeSpans[0].spans
  const traceId = '2c13ec56861390fe2a3a6e3ac0c39627'
  expect(spans).toMatchObject([
    {
      traceId,
      spanId: '4e36e0111037a12c',
      attributes: [
        { key: 'orca.run.has_active_dispatches', value: { boolValue: false } },
        { key: 'orca.run.history_incomplete', value: { boolValue: false } },
        { key: 'orca.task.authorship_available', value: { boolValue: false } }
      ]
    },
    { traceId, spanId: 'dfd9231ea364777a', parentSpanId: '4e36e0111037a12c' },
    {
      traceId,
      spanId: '26aaa8f7f72990ce',
      parentSpanId: 'dfd9231ea364777a',
      endTimeUnixNano: '1700000000123000000',
      status: { code: 2 }
    },
    {
      traceId,
      spanId: 'ea4a4c7d893bae99',
      parentSpanId: 'dfd9231ea364777a',
      status: { code: 1 },
      links: [{ traceId, spanId: '26aaa8f7f72990ce' }]
    }
  ])
  expect(JSON.stringify(trace)).not.toMatch(/private|run_|task_|ctx_/)
  expect(() =>
    encodeRunTrace(runId, {
      ...snapshot,
      attempts: [{ ...first, workerState: 'private' }, retry]
    })
  ).toThrow(expect.objectContaining({ code: 'invalid_response' }))
  expect(() =>
    encodeRunTrace(runId, {
      ...snapshot,
      attempts: [first, { ...retry, taskId: 'task_000000000005' }]
    })
  ).toThrow(expect.objectContaining({ code: 'invalid_response' }))
})

test('a worker can start a follow-up of a different worker', () => {
  const { runId, first, retry, snapshot } = retryFixture()
  const source = {
    ...retry,
    taskId: 'task_000000000005',
    dispatchId: 'ctx_000000000006',
    retryOf: null,
    startMs: first.startMs,
    endMs: first.endMs
  }
  const child = {
    ...source,
    taskId: 'task_000000000007',
    dispatchId: 'ctx_000000000008',
    startMs: 1700000000250,
    endMs: 1700000000400,
    creator: retry.dispatchId,
    followUpOf: source.dispatchId
  }
  const trace = encodeRunTrace(runId, {
    ...snapshot,
    retained: 4,
    attempts: [source, first, retry, child]
  })
  expect(trace.resourceSpans[0].scopeSpans[0].spans.at(-1)).toMatchObject({
    links: [
      {
        spanId: 'ea4a4c7d893bae99',
        attributes: [{ key: 'orca.link.kind', value: { stringValue: 'started_by' } }]
      },
      {
        spanId: '8796d4b181801c0e',
        attributes: [{ key: 'orca.link.kind', value: { stringValue: 'follow_up' } }]
      }
    ]
  })
})

test('trace diagnostics never echo unrecognized host codes or private recovery fields', () => {
  const data = { active: 'private state', message: 'private error', nextSteps: ['private step'] }
  expect(runTraceError('private code', data)).not.toContain('private')
  expect(runTraceError('run_trace_unavailable', data)).not.toContain('private')
})
