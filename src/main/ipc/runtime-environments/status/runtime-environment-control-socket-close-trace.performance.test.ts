// Perf contract for #58440: a host refusing every dial once wrote 152,819 of these spans to one trace.
import { afterEach, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../../observability/tracer'
import { traceSharedControlSocketClose } from './runtime-environment-control-socket-close-trace'
import type { SharedControlSocketCloseRecord } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import { logSharedControlSocketClose } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-diagnostics-log'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'

type TracedSpan = { name: string; attributes: Record<string, unknown> }

const refused: SharedControlSocketCloseRecord = {
  cause: 'socket_close',
  errorCode: 'remote_runtime_unavailable',
  closeCode: 4001,
  state: 'awaiting_authenticated',
  lastRttMs: null,
  socketUptimeMs: 4,
  readyUptimeMs: null,
  reconnectAttempt: 0,
  pendingRequestCount: 0,
  subscriptionCount: 2
}

afterEach(() => {
  setActiveSink(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function isTracedSpan(record: unknown): record is TracedSpan {
  return typeof record === 'object' && record !== null && 'name' in record && 'attributes' in record
}

function recordSpans(): TracedSpan[] {
  const spans: TracedSpan[] = []
  setActiveSink({
    push: (record) => void (isTracedSpan(record) && spans.push(record)),
    flush() {},
    close() {}
  })
  return spans
}

it('traces a storm of identical closes as a few spans per window and summaries that count the rest', () => {
  vi.useFakeTimers()
  const spans = recordSpans()
  // One close every 3 s, as the hub's dominant environment logged.
  for (let close = 0; close < 152_819; close += 1) {
    traceSharedControlSocketClose('env-storm', { ...refused, reconnectAttempt: close })
    vi.advanceTimersByTime(3_000)
  }
  traceSharedControlSocketClose('env-quiet', { ...refused, closeCode: 1006, state: 'ready' })
  vi.advanceTimersByTime(300_000)

  const storm = spans.filter((span) => span.attributes.environmentId === 'env-storm')
  const traced = storm.filter((span) => span.name === 'remote-runtime.control-socket-close')
  const summaries = storm.filter(
    (span) => span.name === 'remote-runtime.control-socket-close-summary'
  )
  // 100 closes per 5-minute window: 3 traced, 97 summarized; the last window holds 19.
  expect(traced).toHaveLength(4_587)
  expect(summaries).toHaveLength(1_529)
  expect(summaries[0].attributes).toMatchObject({
    environmentId: 'env-storm',
    closeCode: 4001,
    state: 'awaiting_authenticated',
    suppressedCount: 97
  })
  const suppressed = summaries.reduce(
    (sum, span) => sum + Number(span.attributes.suppressedCount),
    0
  )
  expect(traced.length + suppressed).toBe(152_819)
  // Another host's close in the storm is still traced in full.
  expect(spans.filter((span) => span.attributes.environmentId === 'env-quiet')).toMatchObject([
    { name: 'remote-runtime.control-socket-close', attributes: { closeCode: 1006, state: 'ready' } }
  ])
})

it('keeps a protocol error and its peer evidence after a burst of refused connects', () => {
  vi.useFakeTimers()
  const spans = recordSpans()
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const connectRefused = {
    ...refused,
    cause: 'socket_error',
    closeCode: null,
    state: 'awaiting_ready'
  } as const
  const peerHandshake = {
    framing: 'v2',
    frameKind: 'text',
    frameLength: 18,
    shape: 'object',
    type: 'e2ee_ready'
  } as const
  const protocolError = new RemoteRuntimeClientError(
    'invalid_runtime_response',
    'Remote Orca runtime returned an unexpected E2EE handshake frame.',
    { data: { peerHandshake } }
  )
  const log = (cause: 'socket_error' | 'protocol_error', error: Error): void =>
    logSharedControlSocketClose({
      environmentId: 'env-mixed',
      cause,
      state: 'awaiting_ready',
      pendingRequests: new Map(),
      subscriptions: new Map(),
      // An earlier socket's close code: it must not key these closes.
      lastClose: { code: 4001, reason: 'Unauthorized' },
      error
    })
  for (let close = 0; close < 4; close += 1) {
    traceSharedControlSocketClose('env-mixed', connectRefused)
    log('socket_error', new Error('connect ECONNREFUSED 127.0.0.1:9'))
  }
  traceSharedControlSocketClose('env-mixed', {
    ...connectRefused,
    cause: 'protocol_error',
    errorCode: 'invalid_runtime_response',
    peerHandshake
  })
  log('protocol_error', protocolError)

  expect(spans.map((span) => span.attributes.cause)).toEqual([
    'socket_error',
    'socket_error',
    'socket_error',
    'protocol_error'
  ])
  expect(spans.at(-1)?.attributes.peerHandshake).toEqual(peerHandshake)
  expect(warnings.mock.calls.map(([, fields]) => fields)).toMatchObject([
    { cause: 'socket_error', error: 'connect ECONNREFUSED 127.0.0.1:9' },
    { cause: 'socket_error' },
    { cause: 'socket_error' },
    { cause: 'protocol_error', peerHandshake }
  ])
})
