import { expect } from 'vitest'
import { hasActiveTraceSink, setActiveSink, type TracerSink } from '../../../observability/tracer'
import { captureConsole } from '../../../text-generation/failures/failure-log-containment.test-support'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'

export type ProductionLogCapture = ReturnType<typeof captureProductionLogs>

export function captureProductionLogs() {
  // There is no getter to save a foreign sink, so refuse to replace one.
  expect(hasActiveTraceSink(), 'another trace sink is active').toBe(false)
  const records: unknown[] = []
  const sink: TracerSink = {
    push: (record) => records.push(record),
    flush() {},
    close() {}
  }
  setActiveSink(sink)
  let installed = true
  let consoleCapture: ReturnType<typeof captureConsole>
  try {
    consoleCapture = captureConsole()
  } catch (error) {
    // A setup failure must not leave this test's sink installed for the next one.
    setActiveSink(null)
    throw error
  }
  const clock = { now: 0 }
  return {
    logger: createStructuredAgentSessionLogger({ now: () => clock.now }),
    records,
    calls: consoleCapture.calls,
    clock,
    restore: () => {
      consoleCapture.restore()
      if (installed) {
        installed = false
        setActiveSink(null)
        expect(hasActiveTraceSink()).toBe(false)
      }
    }
  }
}

type SpanRecord = { type: unknown; name: unknown; attributes: unknown; exit: unknown }

function isSpanRecord(value: unknown): value is SpanRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'name' in value &&
    'attributes' in value &&
    'exit' in value
  )
}

export function expectWrite(
  capture: Pick<ProductionLogCapture, 'records' | 'calls'>,
  index: number,
  scope: string,
  message: string,
  suppressed = 0
): void {
  const record = capture.records[index]
  if (!isSpanRecord(record)) {
    throw new Error(`no span record at index ${index}`)
  }
  const count = suppressed > 0 ? { suppressed } : {}
  expect(record.type).toBe('effect-span')
  expect(record.name).toBe(`agentSession.${scope}`)
  expect(record.attributes).toStrictEqual({ level: 'warn', message, ...count })
  expect(record.exit).toStrictEqual({ _tag: 'Failure', cause: message })
  expect(capture.calls[index]).toStrictEqual({
    level: 'warn',
    args: [`[agent-session] ${scope}: ${message}`, { scope, ...count }]
  })
}
