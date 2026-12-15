import { describe, expect, it } from 'vitest'
import { claudeTookHookAnswer } from './claude-tool-result-close'

const denied = (text: string) => ({ hookDecision: null, result: { isError: true, text } })

describe('claudeTookHookAnswer', () => {
  it("credits Orca's deny when the result is its bare message", () => {
    expect(claudeTookHookAnswer(denied('not needed'), 'deny', 'not needed')).toBe(true)
  })

  it("credits Orca's deny when Code Mode prefixes its message, and only that message", () => {
    expect(
      claudeTookHookAnswer(denied('Permission denied for Bash: not needed'), 'deny', 'not needed')
    ).toBe(true)
    expect(
      claudeTookHookAnswer(denied('Permission denied for Bash: use another'), 'deny', 'not needed')
    ).toBe(false)
  })
})
