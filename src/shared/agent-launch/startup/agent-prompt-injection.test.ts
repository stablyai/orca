import { describe, expect, it } from 'vitest'
import { isHeldAgentPromptDraft } from './agent-prompt-injection'

describe('isHeldAgentPromptDraft', () => {
  it('recognizes Claude [Pasted text] chips for multiline and single-line prompts', () => {
    expect(
      isHeldAgentPromptDraft('[Pasted text #1 +4 lines]', 'one\ntwo\nthree\nfour\nfive', 0)
    ).toBe(true)
    expect(isHeldAgentPromptDraft('[Pasted text #1]', 'x'.repeat(1200), 0)).toBe(true)
  })
})
