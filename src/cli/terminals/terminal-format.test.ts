import { describe, expect, it } from 'vitest'
import { formatTerminalAgentStatus } from './terminal-format'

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
