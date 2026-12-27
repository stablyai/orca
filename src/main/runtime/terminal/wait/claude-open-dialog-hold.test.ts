import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isClaudeDialogHoldingPane, showsClaudeQuestion } from './claude-open-dialog-hold'

const NOW = 1_800_000_000_000
// Captured from Claude Code 2.1.341: every option carries a description row.
const DIALOG = [
  '  Ask · Color',
  '  Which color do you prefer?',
  '  ❯ 1. Red',
  '       A warm, bold color often tied to energy and passion.',
  '    2. Blue',
  '       A cool, calm color often tied to trust and stability.',
  '    3. Type something else',
  '  ↑/↓ to navigate · enter to select · esc to cancel'
]
const COMPOSER = ['─'.repeat(40), '❯ ', '─'.repeat(40)]

function hold(
  minutesOld: number,
  lines: readonly string[] | null,
  state: AgentStatusIpcPayload['state'] = 'waiting',
  trustedLines: readonly string[] | null = null
): boolean {
  const row: AgentStatusIpcPayload = {
    paneKey: 'tab:leaf',
    connectionId: null,
    agentType: 'claude',
    state,
    prompt: '',
    receivedAt: NOW - minutesOld * 60_000,
    stateStartedAt: NOW - minutesOld * 60_000
  }
  return isClaudeDialogHoldingPane({
    row,
    respawnedAt: undefined,
    readScreenLines: () => lines,
    readTrustedScreenLines: () => trustedLines,
    now: NOW
  })
}

describe('isClaudeDialogHoldingPane', () => {
  it('holds while the screen shows the dialog, however long it has been open', () => {
    expect(hold(1, DIALOG)).toBe(true)
    expect(hold(11, DIALOG)).toBe(true)
    expect(hold(24 * 60, DIALOG)).toBe(true)
    expect(hold(1, COMPOSER)).toBe(false)
  })

  it('reads a question box only when its keyboard footer is the last painted line', () => {
    expect(showsClaudeQuestion(DIALOG)).toBe(true)
    expect(showsClaudeQuestion([...DIALOG, ...COMPOSER])).toBe(false)
  })

  it('holds when a narrow pane wraps the footer across two rows (#83376)', () => {
    const freeTextRow = [
      '  Ask · Color',
      '  Which color do you prefer?',
      '    1. Red',
      '       A warm, bold color often tied to energy and passion.',
      '    2. Blue',
      '       A cool, calm color often tied to trust and stability.',
      '  ❯ 3. Type something else',
      '  enter to submit · ctrl+g to edit in Vim · esc to',
      '  cancel'
    ]
    const optionRow = [
      ...DIALOG.slice(0, -1),
      '  ↑/↓ to navigate · enter to select · esc to',
      '  cancel'
    ]
    expect(hold(1, freeTextRow)).toBe(true)
    // No deciding hook row: only the trusted screen can hold.
    for (const question of [freeTextRow, optionRow]) {
      expect(hold(1, null, 'working', question)).toBe(true)
      expect(hold(1, null, 'working', [...question, ...COMPOSER])).toBe(false)
    }
  })
})
