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
