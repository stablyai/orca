import { describe, expect, it } from 'vitest'
import {
  buildAcceptedAgentPromptDelivery,
  type AgentPromptActivity
} from './agent-prompt-submission-verification'

const idle: AgentPromptActivity = {
  generation: 1,
  permissionSequence: 0,
  workingSequence: 0,
  explicitWorkingStartedAt: null,
  outputSequence: 0,
  status: 'idle'
}

describe('buildAcceptedAgentPromptDelivery', () => {
  // #60465: dsh-tui can drop or hold a launch brief, so its receipt must wait for the turn-start hook.
  it('settles a dsh brief on observed turn start, not on the write', () => {
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId: 'req-1',
      foregroundAgent: null,
      launchAgent: 'dsh',
      processIncarnation: 'inc-1',
      generation: 1,
      baseline: idle,
      submit: { pastedAt: 1, renderWait: 'quiet', enteredAt: 2 }
    })
    expect(settlementAgent).toBe('dsh')
    expect(inputAccepted).toMatchObject({ provider: 'dsh', observation: 'supported' })
  })
})
