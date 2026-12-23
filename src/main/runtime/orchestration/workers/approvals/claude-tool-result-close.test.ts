import { describe, expect, it } from 'vitest'
import { claudeTookHookAnswer, claudeUserStoppedTurn } from './claude-tool-result-close'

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

// Claude 2.1.352 tool_result texts for a person's No/Esc, and for a No with feedback.
const REJECTED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). "

it('stops the turn only on a plain No, not a No whose feedback keeps Claude working', () => {
  const close = (text: string) => claudeUserStoppedTurn({ isError: true, text })
  expect(
    close(`${REJECTED}STOP what you are doing and wait for the user to tell you how to proceed.`)
  ).toBe(true)
  expect(
    close(
      `${REJECTED}To tell you how to proceed, the user said:\nSTOP what you are doing, use trash`
    )
  ).toBe(false)
})
