import { describe, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from './orchestration-compatibility-envelope'

const CHAT = '55555555-5555-4555-8555-555555555555'

describe('the session a connector call names', () => {
  it('is sent with a bot chat’s reply, reaction and action, so the host can verify the chat', () => {
    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT })
    for (const method of ['connector.act', 'connector.reply', 'connector.react']) {
      expect(
        evidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence?.agentSessionId
      ).toBe(CHAT)
      // A session id names a chat only on its own host.
      expect(
        evidence.envelopeFor(method, { remote: true, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence
      ).toBeUndefined()
    }
  })

  it('sends sessionCallerToken only on local orchestration calls, not remote calls or non-orchestration calls', () => {
    const evidence = new OrchestrationRequestEvidence({
      ORCA_AGENT_SESSION_ID: CHAT,
      ORCA_AGENT_SESSION_CALLER_TOKEN: 'secret-caller-token'
    })
    expect(
      evidence.envelopeFor('orchestration.runUse', {
        remote: false,
        mutation: true,
        requestId: 'req-1'
      }).orchestrationCompatibilityEvidence
    ).toEqual({
      agentSessionId: CHAT,
      sessionCallerToken: 'secret-caller-token'
    })
    expect(
      evidence.envelopeFor('orchestration.runUse', {
        remote: true,
        mutation: true,
        requestId: 'req-remote-mut'
      }).orchestrationCompatibilityEvidence
    ).toEqual({
      agentSessionId: CHAT
    })
    expect(
      evidence.envelopeFor('orchestration.taskList', {
        remote: true,
        mutation: false,
        requestId: 'req-2'
      }).orchestrationCompatibilityEvidence
    ).toBeUndefined()
    for (const method of ['connector.act', 'browser.open', 'terminal.create']) {
      expect(
        evidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence
      ).toEqual({ agentSessionId: CHAT })
    }
  })
})
