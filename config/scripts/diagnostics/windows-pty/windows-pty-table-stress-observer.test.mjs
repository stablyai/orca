// Pin that the Windows stress observer never reports text its scrub could not fully clean.
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redactTranscript } from '../terminal-transcripts/pty-transcript-secret-scan.mjs'
import {
  createStressObserver,
  sanitizeStressText,
  WITHHELD_STRESS_TEXT
} from './windows-pty-table-stress-observer.mjs'

vi.mock('../terminal-transcripts/pty-transcript-secret-scan.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, redactTranscript: vi.fn(actual.redactTranscript) }
})

const { redactTranscript: realRedactTranscript } = await vi.importActual(
  '../terminal-transcripts/pty-transcript-secret-scan.mjs'
)

const ESC = '\x1b'

beforeEach(() => {
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'qzscanuser' })
  vi.spyOn(os, 'hostname').mockReturnValue('qzscanhost')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(redactTranscript).mockImplementation(realRedactTranscript)
})

// Drives the observer through the same report callback the stress harness serializes to stdout.
function observe(output) {
  const lines = []
  const observer = createStressObserver((phase, details) => {
    lines.push(JSON.stringify({ phase, ...details }))
  })
  const input = new EventEmitter()
  // Production sockets carry an error listener; the observer only adds an errorMonitor one.
  input.on('error', () => {})
  const proc = {
    pid: 4242,
    _pty: 7,
    _isReady: true,
    _agent: { _inSocket: input },
    onData() {},
    onExit() {}
  }
  observer.watch({ proc, output }, { round: 0, slot: 0 })
  return {
    lines,
    pending: () => observer.pending('complete-state'),
    pipeError: (message) => input.emit('error', new Error(message))
  }
}

function reported(lines, phase) {
  return lines.map((line) => JSON.parse(line)).find((line) => line.phase === phase)
}

describe('windows pty stress observer report', () => {
  it('reports pane output and pipe errors with whole Windows profiles and host names redacted', () => {
    const observed = observe(
      `PS C:\\Users\\Qz Jane Doe \\repo> whoami\r\nqzscanhost\\qzscanuser\r\n${ESC}[32mdone${ESC}[0m`
    )
    observed.pipeError('open C:\\Users\\qz.jane@corp\\AppData\\conpty failed')
    observed.pending()
    expect(reported(observed.lines, 'complete-state').records[0].output).toBe(
      `PS C:\\Users\\${'x'.repeat(12)}\\repo> whoami\r\n${'x'.repeat(10)}\\${'x'.repeat(10)}\r\n${ESC}[32mdone${ESC}[0m`
    )
    expect(reported(observed.lines, 'pipe-error').message).toBe(
      `open C:\\Users\\${'x'.repeat(12)}\\AppData\\conpty failed`
    )
    const emitted = observed.lines.join('\n')
    for (const leaked of ['Jane', 'Doe', 'qz.jane', 'corp', 'qzscanuser', 'qzscanhost']) {
      expect(emitted).not.toContain(leaked)
    }
  })

  it('withholds text whose restored escapes open a finding the stripped text lacked', () => {
    // Stripped, `cwd/Users/...` has no path boundary; with the escape back, the report would leak it.
    const observed = observe(`cwd${ESC}[0m/Users/qzrecorder/repo`)
    observed.pending()
    expect(reported(observed.lines, 'complete-state').records[0].output).toBe(WITHHELD_STRESS_TEXT)
    expect(observed.lines.join('\n')).not.toContain('qzrecorder')
  })

  it('withholds text the scrub reports as still carrying findings', () => {
    const token = 'sk-abcdefghijklmnopqrstuvwx'
    vi.mocked(redactTranscript).mockReturnValue({
      text: `key=${token}`,
      redacted: 0,
      residual: [{ kind: 'vendor-key', line: 1, column: 5, index: 4, match: token }]
    })
    const observed = observe(`key=${token}`)
    observed.pipeError(`bad key=${token}`)
    observed.pending()
    expect(reported(observed.lines, 'complete-state').records[0].output).toBe(WITHHELD_STRESS_TEXT)
    expect(reported(observed.lines, 'pipe-error').message).toBe(WITHHELD_STRESS_TEXT)
    expect(observed.lines.join('\n')).not.toContain(token)
  })

  it('withholds text the scrub changed in length, since escapes would land out of place', () => {
    vi.mocked(redactTranscript).mockReturnValue({ text: 'qz', redacted: 1, residual: [] })
    expect(sanitizeStressText(`${ESC}[1mqzscanuser${ESC}[0m`)).toBe(WITHHELD_STRESS_TEXT)
  })
})
