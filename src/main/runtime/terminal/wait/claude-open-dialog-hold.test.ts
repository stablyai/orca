import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  isClaudeDialogHoldingPane,
  showsAgentDialog,
  showsClaudeQuestion
} from './claude-open-dialog-hold'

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

  it('caps the hold on the hook row alone when the screen cannot be read', () => {
    expect(hold(1, null)).toBe(true)
    expect(hold(11, null)).toBe(false)
  })

  it('holds for Claude dialogs whose only footer hint is a lowercase esc to cancel', () => {
    // Footer captured from Claude Code 2.1.345; a wrapped option hides the cursored-list rule.
    const permission = [
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '      (runs the command once)',
      '   2. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
    expect(hold(1, permission)).toBe(true)
    expect(hold(11, permission)).toBe(true)
  })

  it("does not mistake another agent's working spinner for a dialog", () => {
    expect(showsAgentDialog(['⠏ Thinking... (esc to cancel, 5s)'])).toBe(false)
  })

  it('reads a question box only when its keyboard footer is the last painted line', () => {
    expect(showsClaudeQuestion(DIALOG)).toBe(true)
    expect(showsClaudeQuestion([...DIALOG, ...COMPOSER])).toBe(false)
  })

  it('holds a question box on the trusted screen when no hook row decides', () => {
    expect(hold(1, null, 'working', DIALOG)).toBe(true)
    expect(hold(11, null, 'waiting', DIALOG)).toBe(true)
    expect(hold(1, null, 'done', COMPOSER)).toBe(false)
  })
})
