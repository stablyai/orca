// The host can refuse a chat's own close only if the CLI names the calling chat on `agent.closeChat`.
import { describe, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from './orchestration-compatibility-envelope'

describe('chat close evidence', () => {
  it('names the calling chat on agent.closeChat', () => {
    const chat = '55555555-5555-4555-8555-555555555555'
    const envelope = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: chat }).envelopeFor(
      'agent.closeChat',
      { remote: false, mutation: true, requestId: undefined }
    )
    expect(envelope.orchestrationCompatibilityEvidence?.agentSessionId).toBe(chat)
  })
})
