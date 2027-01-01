import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeFromAgentOutput } from './source-control-agent-failure'
import {
  captureConsole,
  expectNoMarkers,
  MARKERS,
  type ConsoleCall
} from './failure-log-containment.test-support'
import { exitCodeLogValue, operationLogName } from './text-generation-log-fields'

const OUT = `dictated ${MARKERS.out} words`
const ERR = `agent said ${MARKERS.err} ${MARKERS.path}`

let consoleCapture: ReturnType<typeof captureConsole>
let calls: ConsoleCall[]
beforeEach(() => {
  consoleCapture = captureConsole()
  calls = consoleCapture.calls
})
afterEach(() => consoleCapture.restore())

function finalize(
  overrides: Partial<Parameters<typeof finalizeFromAgentOutput>[0]> & { code: number | null }
) {
  return finalizeFromAgentOutput({
    stdout: OUT,
    stderr: ERR,
    label: MARKERS.label,
    operation: 'commit-message',
    ...overrides
  })
}

describe('generator failure logs', () => {
  it.each([1, null])('logs only fixed metadata when the agent exits with %s', (code) => {
    const result = finalize({ code })

    expect(calls).toEqual([
      {
        level: 'error',
        args: [
          '[commit-message] Generator failed:',
          {
            operation: 'commit-message',
            exitCode: code,
            stdoutLength: OUT.length,
            stderrLength: ERR.length
          }
        ]
      }
    ])
    expectNoMarkers(calls)
    // The person still gets the label and both streams behind Details.
    expect(result.success).toBe(false)
    expect(!result.success && result.error).toContain(MARKERS.label)
    expect(!result.success && result.failureOutput).toEqual({
      label: MARKERS.label,
      exitCode: code,
      stdout: OUT,
      stderr: ERR
    })
  })

  it('logs only fixed metadata when the agent exits cleanly with nothing but stderr', () => {
    const result = finalize({ code: 0, stdout: '' })

    expect(calls).toEqual([
      {
        level: 'error',
        args: [
          '[commit-message] Generator returned no stdout but wrote to stderr:',
          { operation: 'commit-message', exitCode: 0, stdoutLength: 0, stderrLength: ERR.length }
        ]
      }
    ])
    expectNoMarkers(calls)
    expect(!result.success && result.failureOutput?.stderr).toBe(ERR)
  })

  it('rejects inherited keys, coercible objects and invalid exit codes', () => {
    expect(operationLogName(MARKERS.operation)).toBe('unknown')
    expect(operationLogName('constructor')).toBe('unknown')
    expect(operationLogName({ toString: () => 'commit-message' })).toBe('unknown')
    expect(exitCodeLogValue(MARKERS.err)).toBeNull()
    expect(exitCodeLogValue(1.5)).toBeNull()
  })
})
