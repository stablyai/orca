import { describe, expect, it } from 'vitest'
import {
  captureAgentGenerationFailureOutput,
  formatAgentGenerationFailureOutputForDisplay
} from './agent-failure-output'

const HEAD_LIMIT = 16 * 1024
const TAIL_LIMIT = 48 * 1024
const STREAM_LENGTH = 256 * 1024
const fakeOpenAiKey = `sk-proj-${'FAKEtestONLY'.repeat(4)}`

function displayedStderr(stderr: string): string {
  const output = captureAgentGenerationFailureOutput('agent', 1, '', stderr)
  if (!output) {
    throw new Error('expected captured failure output')
  }
  const text = formatAgentGenerationFailureOutputForDisplay(output)
  return text.slice(text.indexOf('[stderr]\n') + '[stderr]\n'.length)
}

describe('captureAgentGenerationFailureOutput', () => {
  it('keeps emoji straddling the head and tail caps whole', () => {
    const head = `${'a'.repeat(16 * 1024 - 1)}😀`
    const tail = `😀${'c'.repeat(48 * 1024 - 1)}`
    const output = captureAgentGenerationFailureOutput(
      'agent',
      1,
      '',
      `${head}${'b'.repeat(10)}${tail}`
    )

    expect(output?.stderr.isWellFormed()).toBe(true)
    expect(output?.stderr).toBe(
      `${'a'.repeat(16 * 1024 - 1)}\n… (14 characters omitted) …\n${'c'.repeat(48 * 1024 - 1)}`
    )
  })
})

describe('formatAgentGenerationFailureOutputForDisplay', () => {
  it.each([
    ['head', HEAD_LIMIT - 20],
    ['tail', STREAM_LENGTH - TAIL_LIMIT - 20]
  ])('hides a key straddling the %s cut', (_cut, keyAt) => {
    const text = displayedStderr(
      `${'a '.repeat(keyAt / 2)}${fakeOpenAiKey}`.padEnd(STREAM_LENGTH, ' b')
    )

    expect(text).toContain('characters omitted')
    expect(text).not.toContain('FAKE')
    expect(text).not.toContain('sk-')
  })

  it('hides a key block whose BEGIN the tail cut omits', () => {
    const block = `-----BEGIN PRIVATE KEY-----\n${'FAKEtestONLYpemBODY\n'.repeat(40)}-----END PRIVATE KEY-----\n`
    // Places the tail cut in the middle of the block body.
    const after = 'Error: final\n'.padStart(TAIL_LIMIT - block.length / 2, 'ok\n')
    const text = displayedStderr(`${'a\n'.repeat(64 * 1024)}${block}${after}`)

    expect(text).not.toContain('FAKEtestONLY')
    expect(text).not.toContain('END PRIVATE KEY')
    expect(text).toContain('Error: final')
  })

  it('keeps the tail error line when the head ends inside an unterminated key block', () => {
    const stderr = `starting\n-----BEGIN PRIVATE KEY-----\n${'FAKEtestONLYpemBODY\n'.repeat(64)}`
    const text = displayedStderr(`${stderr.padEnd(STREAM_LENGTH, 'compiling ok\n')}\nError: auth`)

    expect(text).not.toContain('FAKEtestONLY')
    expect(text).toContain('Error: auth')
  })

  it('keeps a whitespace-free stream within one cut-edge run of each captured end', () => {
    const [head, tail] = displayedStderr('x'.repeat(300 * 1024)).split(
      /\n… \(\d+ characters omitted\) …\n/
    )

    expect(head).toBe('x'.repeat(HEAD_LIMIT - 256))
    expect(tail).toBe('x'.repeat(TAIL_LIMIT - 256))
  })

  it.each([
    ['an ANSI sequence', '\u001b[0m'],
    ['a zero-width character', '\u200b']
  ])('redacts a key split by %s', (_name, separator) => {
    const split = `${fakeOpenAiKey.slice(0, 20)}${separator}${fakeOpenAiKey.slice(20)}`
    const text = displayedStderr(`error: ${split}\nboom`)

    expect(text).not.toContain('FAKEtestONLY')
    expect(text).toContain('[redacted:openai-key]')
    expect(text).toContain('boom')
  })
})
