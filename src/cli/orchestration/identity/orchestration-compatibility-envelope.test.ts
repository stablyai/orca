import { describe, expect, it } from 'vitest'
import {
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '../../../shared/orchestration/orchestration-compatibility-evidence'
import { OrchestrationRequestEvidence } from './orchestration-compatibility-envelope'

const CHAT = '55555555-5555-4555-8555-555555555555'

describe('the session a connector call names', () => {
  it('is sent with a bot chat’s reply, reaction and action, so the host can verify the chat', () => {
    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT })
    for (const method of [
      'connector.act',
      'connector.reply',
      'connector.react',
      'connector.postOwner'
    ]) {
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

  it('sends same-host terminal identity on browser commands without leaking secrets or WSL stamps', () => {
    const opts = { remote: false, mutation: false, requestId: undefined }
    const local = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'term-1',
      ORCA_AGENT_LAUNCH_TOKEN: 'secret-token'
    })
    expect(local.envelopeFor('browser.snapshot', opts).orchestrationCompatibilityEvidence).toEqual({
      terminalHandle: 'term-1'
    })
    expect(
      local.envelopeFor('browser.snapshot', { ...opts, remote: true })
        .orchestrationCompatibilityEvidence
    ).toBeUndefined()
    const wsl = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'win-term-1',
      ORCA_AGENT_SESSION_ID: CHAT,
      [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
      [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
      [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
    })
    expect(
      wsl.envelopeFor('browser.snapshot', opts).orchestrationCompatibilityEvidence
    ).toBeUndefined()
  })
})
