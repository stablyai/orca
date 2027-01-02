import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { HeadlessTerminalRow } from '../../../daemon/emulation/headless-terminal-rows'
import { projectTerminalRows } from '../../../daemon/emulation/terminal-screen-projection'
import { terminalRequestError } from '../../orchestration/workers/turn-stops/terminal-request-error'
import {
  detectCursorTerminalUsageLimit,
  type CursorTerminalScreen
} from './cursor-terminal-usage-limit'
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

function projectRows(raw: readonly (string | HeadlessTerminalRow)[]): CursorTerminalScreen {
  const rows = raw.map((entry): HeadlessTerminalRow =>
    typeof entry === 'string'
      ? { text: entry, metadata: { wrapped: false, trailingSpaces: 0 } }
      : entry
  )
  return projectTerminalRows(rows, 15)
}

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

  it('reads the notice from the projected stop screen when the hook row carries no message', () => {
    const screen = projectRows([
      '  Cursor Agent',
      '  Working on task',
      '',
      '  → Plan, search, build anything',
      '  Error: Weekly usage limit reached. It resets in 3 days. Buy credits to keep going now.'
    ])
    expect(screen.lines).not.toContain('')
    const row = cursorRow()
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toMatchObject({
      limit: { window: 'weekly', resetsAt: NOW + 3 * DAY_MS },
      detail: expect.stringContaining('Weekly usage limit reached')
    })

    const error = terminalRequestError(row, { screen })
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

  it('unwraps the notice across projected wrapped rows using tailRows', () => {
    const screen = projectRows([
      '  Cursor Agent',
      '  → Plan, search, build anything',
      '  Error: Weekly usage limit reached. It res',
      {
        text: 'ets in 2 days.',
        metadata: { wrapped: true, trailingSpaces: 0 }
      }
    ])
    expect(screen.tailRows?.[3]?.wrapped).toBe(true)
    expect(detectCursorTerminalUsageLimit(cursorRow(), NOW, screen)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + 2 * DAY_MS },
      detail: 'Error: Weekly usage limit reached. It resets in 2 days.'
    })
  })

  it('keeps the weekly window when the notice names no reset time', () => {
    const row = cursorRow({ lastAssistantMessage: 'Weekly usage limit reached.' })
    expect(detectCursorTerminalUsageLimit(row, NOW)).toEqual({
      limit: { window: 'weekly' },
      detail: 'Weekly usage limit reached.'
    })
  })

  it('does not attach reset timing from an unrelated line after the quota notice', () => {
    const row = cursorRow({
      lastAssistantMessage: 'Weekly usage limit reached.\nRetry in 5 minutes.'
    })
    expect(detectCursorTerminalUsageLimit(row, NOW)).toEqual({
      limit: { window: 'weekly' },
      detail: 'Weekly usage limit reached.'
    })
    const screen = projectRows([
      '  Cursor Agent',
      '  Error: Weekly usage limit reached.',
      '  Retry in 5 minutes.',
      '  → Plan, search, build anything'
    ])
    expect(detectCursorTerminalUsageLimit(cursorRow(), NOW, screen)).toEqual({
      limit: { window: 'weekly' },
      detail: 'Error: Weekly usage limit reached.'
    })
  })

  it('keeps a multiline Error prefix notice and its reset time while dropping a later line', () => {
    const expected = {
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS },
      detail: 'Error: Weekly usage limit reached. It resets in 1 day.'
    }
    const row = cursorRow({
      lastAssistantMessage:
        'Error:\nWeekly usage limit reached. It resets in 1 day.\nRetry in 5 minutes.'
    })
    expect(detectCursorTerminalUsageLimit(row, NOW)).toEqual(expected)
    const screen = projectRows([
      '  Cursor Agent',
      '  Error:',
      '  Weekly usage limit reached. It resets in 1 day.',
      '  Retry in 5 minutes.',
      '  → Plan, search, build anything'
    ])
    expect(detectCursorTerminalUsageLimit(cursorRow(), NOW, screen)).toEqual(expected)
  })

  it('reads reset timing from a later source when the first notice names none', () => {
    const row = cursorRow({ lastAssistantMessage: 'Weekly usage limit reached.' })
    const screen = projectRows(['Weekly usage limit reached. It resets in 2 days.'])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + 2 * DAY_MS },
      detail: 'Weekly usage limit reached. It resets in 2 days.'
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

  it('reads the final screen notice when the hook message is tool output', () => {
    const row = cursorRow({
      lastAssistantMessage: 'quoted tool output',
      lastAssistantMessageIsToolOutput: true
    })
    const screen = projectRows([
      '  Cursor Agent',
      '  Weekly usage limit reached. It resets in 5 days.',
      '  → Plan, search, build anything',
      '  Error: Weekly usage limit reached. It resets in 1 day.'
    ])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS },
      detail: 'Error: Weekly usage limit reached. It resets in 1 day.'
    })
    expect(terminalRequestError(row, { screen })).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: NOW + DAY_MS }
    })
  })

  it('ignores a tool-printed quota notice followed by an unrelated error', () => {
    const row = cursorRow({
      lastAssistantMessage: 'connection reset by peer',
      lastAssistantMessageIsToolOutput: true,
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: NOW,
        failure: { error: 'connection_reset', message: 'connection reset by peer' }
      }
    })
    const screen = projectRows([
      '  Cursor Agent',
      '  Working on task',
      '  $ cat saved-error.txt',
      '  Weekly usage limit reached. It resets in 1 day.',
      '  Error: connection reset by peer',
      '  → Plan, search, build anything'
    ])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toBeNull()
    expect(terminalRequestError(row, { screen })).toBeNull()
  })

  it('keeps detecting a genuine final screen limit when the row is marked as tool output', () => {
    const row = cursorRow({
      lastAssistantMessage: 'quoted tool output',
      lastAssistantMessageIsToolOutput: true
    })
    const screen = projectRows([
      '  Cursor Agent',
      '  $ cat saved-error.txt',
      '  Weekly usage limit reached. It resets in 5 days.',
      '  → Plan, search, build anything',
      '  Error: Weekly usage limit reached. It resets in 1 day.'
    ])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toEqual({
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS },
      detail: 'Error: Weekly usage limit reached. It resets in 1 day.'
    })
  })

  it.each([
    'Weekly usage limit reached. It resets in 1 day.',
    'Error: Weekly usage limit reached. It resets in 1 day.'
  ])('does not promote the quoted tool output %s into a quota stop', (notice) => {
    const row = cursorRow({
      lastAssistantMessage: notice,
      lastAssistantMessageIsToolOutput: true
    })
    const screen = projectRows(['  Cursor Agent', '  $ cat saved-error.txt', notice])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toBeNull()
    expect(terminalRequestError(row, { screen })).toBeNull()
  })

  it('detects a bare quota notice after unrelated tool output', () => {
    const row = cursorRow({
      lastAssistantMessage: 'build completed',
      lastAssistantMessageIsToolOutput: true
    })
    const screen = projectRows([
      '  Cursor Agent',
      '  build completed',
      '  Weekly usage limit reached. It resets in 1 day.'
    ])
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toMatchObject({
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS }
    })
    expect(terminalRequestError(row, { screen })).toMatchObject({ kind: 'usageLimitReached' })
  })

  it('does not attach a later bare quota quotation to an unrelated error region', () => {
    const screen = projectRows([
      '  Cursor Agent',
      '  Error: connection reset by peer',
      '  Weekly usage limit reached. It resets in 1 day.'
    ])
    expect(terminalRequestError(cursorRow(), { screen })).toBeNull()
  })

  it('accepts a standalone Error prefix with a separate quota line', () => {
    const screen = projectRows([
      '  Cursor Agent',
      '  Error:',
      '  Weekly usage limit reached. It resets in 1 day.'
    ])
    const row = cursorRow({
      lastAssistantMessageIsToolOutput: true,
      lastAssistantMessage: 'unrelated output'
    })
    expect(detectCursorTerminalUsageLimit(row, NOW, screen)).toMatchObject({
      limit: { window: 'weekly', resetsAt: NOW + DAY_MS }
    })
  })

  it('ignores non-quota rows and stale or tool-quoted screen notices above the bottom lines', () => {
    const unrelated = cursorRow({ lastAssistantMessage: 'Finished the task.' })
    expect(detectCursorTerminalUsageLimit(unrelated, NOW)).toBeNull()
    expect(terminalRequestError(unrelated)).toBeNull()

    const notice = 'Weekly usage limit reached. It resets in 1 day.'
    const toolOutput = cursorRow({
      lastAssistantMessage: notice,
      lastAssistantMessageIsToolOutput: true
    })
    expect(detectCursorTerminalUsageLimit(toolOutput, NOW)).toBeNull()
    expect(detectTerminalUsageLimit(toolOutput, NOW)).toBeNull()

    const stale = projectRows([
      notice,
      '  generic output 1',
      '  generic output 2',
      '  generic output 3',
      '  generic output 4',
      '  generic output 5',
      '  Error: command failed',
      '  → Plan, search, build anything'
    ])
    expect(detectCursorTerminalUsageLimit(toolOutput, NOW, stale)).toBeNull()
    expect(terminalRequestError(toolOutput, { screen: stale })).toBeNull()
  })
})
