import { describe, expect, it } from 'vitest'
import { formatTerminalAgentStatus, formatTerminalClose } from './terminal-format'

it.each([
  [{ ptyKilled: true }, 'Closed terminal tab tab-1 (term_1). PTY killed.'],
  [
    { ptyKilled: false, ptyStopVerdict: 'live' as const },
    'Closed terminal tab tab-1 (term_1). The PTY is live.'
  ],
  [
    { ptyKilled: false, ptyStopVerdict: 'unverifiable' as const, ptyStopReason: 'host offline' },
    'Closed terminal tab tab-1 (term_1). The PTY was not confirmed stopped: host offline.'
  ]
])('describes the PTY stop for a tab close %#', (stop, expected) => {
  expect(
    formatTerminalClose({ close: { handle: 'term_1', tabId: 'tab-1', closeMode: 'tab', ...stop } })
  ).toBe(expected)
})

describe('formatTerminalAgentStatus', () => {
  it('prints handle, running flag, and status', () => {
    expect(
      formatTerminalAgentStatus({
        agentStatus: { handle: 'term_worker', isRunningAgent: true, status: 'permission' }
      })
    ).toBe(['handle: term_worker', 'isRunningAgent: true', 'status: permission'].join('\n'))
  })

  it('prints null when the terminal is not running an agent', () => {
    expect(
      formatTerminalAgentStatus({
        agentStatus: { handle: 'term_shell', isRunningAgent: false, status: null }
      })
    ).toBe(['handle: term_shell', 'isRunningAgent: false', 'status: null'].join('\n'))
  })
})
