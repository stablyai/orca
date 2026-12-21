import { describe, expect, it } from 'vitest'
import { retainedPromptBlocks } from './blocked-tail-screen-clear'

const planMenuTail = [
  'implement this plan?',
  '> 1. Yes, implement this plan',
  '  2. No, stay in plan mode',
  'enter select · esc back'
].join('\n')

describe('retainedPromptBlocks', () => {
  it('keeps a live retained block when no screen is readable or it still holds the prompt', () => {
    expect(retainedPromptBlocks('codex', planMenuTail, null)).toBe(true)
    expect(
      retainedPromptBlocks('codex', planMenuTail, [
        'implement this plan?',
        'enter select · esc back'
      ])
    ).toBe(true)
  })

  it('clears a retained block once the caught-up screen shows the ready composer', () => {
    expect(retainedPromptBlocks('codex', planMenuTail, ['› Ask Codex to do anything'])).toBe(false)
  })

  it('does not block when the retained text has no blocked prompt', () => {
    expect(retainedPromptBlocks('codex', 'ready', null)).toBe(false)
  })
})
