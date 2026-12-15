import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { frameAgentStatus } from './frame-agent-status'

const STATUS: AgentStatusEntry = {
  state: 'done',
  prompt: '',
  paneKey: 'tab-1:leaf-1',
  updatedAt: 1,
  stateStartedAt: 1,
  stateHistory: []
}

describe('a framed status’s user-end mark', () => {
  it('marks only a status that names a session', () => {
    const named = { ...STATUS, providerSession: { key: 'session_id' as const, id: 'session-a' } }
    expect(frameAgentStatus(named, 'wt', null, () => true).agentStatus?.resumeRetired).toBe(true)
    expect(
      frameAgentStatus(named, 'wt', null, () => false).agentStatus?.resumeRetired
    ).toBeUndefined()
    expect(
      frameAgentStatus(STATUS, 'wt', null, () => true).agentStatus?.resumeRetired
    ).toBeUndefined()
  })
})
