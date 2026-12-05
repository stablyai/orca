// `--scan --redact` rewrites transcripts in place, so it must never write a partial scrub as success.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runScan } from './capture-agent-pty-transcript.mjs'
import { redactTranscript, scanTranscriptForSecrets } from './pty-transcript-secret-scan.mjs'

vi.mock('./pty-transcript-secret-scan.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, redactTranscript: vi.fn(actual.redactTranscript) }
})

const HALF = 'Q7mZ2pK9vR4tW8yB3nC6hJ1fL5dS0gA'
let dir

beforeEach(() => {
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'qzscanuser' })
  vi.spyOn(os, 'hostname').mockReturnValue('qzscanhost')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  dir = mkdtempSync(join(os.tmpdir(), 'pty-transcript-redact-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('capture --scan --redact', () => {
  it('writes a complete same-length redaction when a local name sits inside a longer token', () => {
    const file = join(dir, 'transcript.txt')
    const text = `key=${HALF}qzscanuser${HALF} end\n`
    writeFileSync(file, text)
    expect(runScan([file], true)).toBe(0)
    const written = readFileSync(file, 'utf8')
    expect(written).toBe(`key=${'X'.repeat(72)} end\n`)
    expect(written).toHaveLength(text.length)
    expect(scanTranscriptForSecrets(written)).toEqual([])
  })

  it('leaves the file unchanged and fails when redaction reports a residual finding', () => {
    const file = join(dir, 'transcript.txt')
    const text = `key=${HALF}qzscanuser${HALF} end\n`
    writeFileSync(file, text)
    const partial = text.replace('qzscanuser', 'xxxxxxxxxx')
    vi.mocked(redactTranscript).mockReturnValueOnce({
      text: partial,
      redacted: 1,
      residual: scanTranscriptForSecrets(partial)
    })
    expect(runScan([file], true)).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(text)
  })
})
