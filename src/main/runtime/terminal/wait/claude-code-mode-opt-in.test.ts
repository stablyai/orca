import { describe, expect, it } from 'vitest'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'

describe('Claude Code Mode opt-in', () => {
  it.each([
    '  ❯ Yes, turn on Code Mode\n    No, start without it',
    '  ❯ No, start without it\r\n    Yes, turn on Code Mode',
    '    Yes, turn on Code Mode\n  ❯ No, start without it'
  ])('recognizes both opt-in choices with a selection', (choices) => {
    expect(detectTerminalWaitBlockedReason(`Code Mode (experimental)\n\n${choices}`)).toBe(
      'agent-code-mode-opt-in'
    )
  })

  it.each([
    'Code Mode (experimental) is on · /code-mode off',
    '❯ Yes, turn on Code Mode',
    'Yes, turn on Code Mode\nNo, start without it'
  ])('does not block on status or unselected text', (text) => {
    expect(detectTerminalWaitBlockedReason(text)).toBeNull()
  })
})
