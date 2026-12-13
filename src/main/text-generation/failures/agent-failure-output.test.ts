import { describe, expect, it } from 'vitest'
import { captureAgentGenerationFailureOutput } from './agent-failure-output'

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
