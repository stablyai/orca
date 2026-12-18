import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { terminalRequestError } from '../../orchestration/workers/turn-stops/terminal-request-error'
import { detectCursorTerminalUsageLimit } from './cursor-terminal-usage-limit'
import { detectTerminalUsageLimit } from './terminal-usage-limit-detect'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const PANE_KEY = 'tab-1:leaf-1'

const cursorRow = (overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload => ({
  agentType: 'cursor',
  state: 'done',
  prompt: '',
  paneKey: PANE_KEY,
  connectionId: null,
  receivedAt: NOW,
  stateStartedAt: NOW,
  mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW },
  ...overrides
})

describe('Cursor terminal usage limits', () => {
  it('reads the weekly quota notice and reset wait from the hook row', () => {
    const row = cursorRow({
      lastAssistantMessage: 'Weekly usage limit reached. It resets in 1 day.'
    })
    expect(detectCursorTerminalUsageLimit(row, NOW)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS },
      detail: 'Weekly usage limit reached. It resets in 1 day.'
    })
    expect(detectTerminalUsageLimit(row, NOW)).toEqual({
      provider: 'cursor',
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS }
    })
  })

  it('reads the notice from the stop screen when the hook row carries no message', () => {
    const screen = [
      '  Cursor Agent',
      'Error: Weekly usage limit reached. It resets in 3 days. Buy credits to keep going now.',
      '  → '
    ].join('\n')
    const row = cursorRow()
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toMatchObject({
      limit: { window: 'weekly', resetsAt: NOW + 3 * DAY_MS },
      detail: expect.stringContaining('Weekly usage limit reached')
    })

    const error = terminalRequestError(row, { screenText: screen })
    expect(error).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: NOW + 3 * DAY_MS },
      facts: {
        agent: 'cursor',
        failureKind: 'usageLimitReached',
        resetsAt: new Date(NOW + 3 * DAY_MS).toISOString()
      }
    })
    expect(error?.text).toContain('Cursor hit its weekly limit.')
    expect(error?.detail).toContain('Weekly usage limit reached. It resets in 3 days.')
  })

  it('keeps the weekly window when the notice names no reset time', () => {
    const row = cursorRow({ lastAssistantMessage: 'Weekly usage limit reached.' })
    expect(detectCursorTerminalUsageLimit(row, NOW)).toEqual({
      limit: { window: 'weekly' },
      detail: 'Weekly usage limit reached.'
    })
  })

  it('reads reset timing from a later source when the first notice names none', () => {
    const row = cursorRow({ lastAssistantMessage: 'Weekly usage limit reached.' })
    const screen = 'Weekly usage limit reached. It resets in 2 days.'
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + 2 * DAY_MS },
      detail: screen
    })
  })

  it('reads the notice from the latest same-turn row passed by the stop reporter', () => {
    const stopRow = cursorRow()
    const latest = cursorRow({
      lastAssistantMessage: 'Weekly usage limit reached. It resets in 1 day.'
    })
    expect(terminalRequestError(stopRow, { cursorRow: latest })).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: NOW + DAY_MS }
    })
  })

  it('ignores non-quota stops and quota wording from tool output', () => {
    const unrelated = cursorRow({ lastAssistantMessage: 'Finished the task.' })
    expect(detectCursorTerminalUsageLimit(unrelated, NOW)).toBeNull()
    expect(terminalRequestError(unrelated)).toBeNull()

    const notice = 'Weekly usage limit reached. It resets in 1 day.'
    const toolOutput = cursorRow({
      lastAssistantMessage: notice,
      lastAssistantMessageIsToolOutput: true
    })
    expect(detectCursorTerminalUsageLimit(toolOutput, NOW, notice)).toBeNull()
    expect(detectTerminalUsageLimit(toolOutput, NOW)).toBeNull()
    expect(terminalRequestError(toolOutput, { screenText: notice })).toBeNull()
  })
})
