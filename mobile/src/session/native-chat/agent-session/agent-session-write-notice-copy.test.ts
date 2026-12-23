import { describe, expect, it, vi } from 'vitest'
import { readAgentSessionRefusalDetails } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-details'
import { agentSessionWriteNoticeParts } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalFailure } from '../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { translate } from '../../../i18n/mobile-i18n'
import { mobileAgentSessionWriteNoticeText } from './agent-session-write-notice-copy'

describe('mobileAgentSessionWriteNoticeText pickUnavailable', () => {
  it('interpolates target and current agent display names with chat-host guidance', () => {
    const details = readAgentSessionRefusalDetails('agent_session_operation_invalid', {
      reason: 'pickUnavailable',
      agent: 'claude',
      targetAgent: 'antigravity'
    })
    const failure = agentSessionRefusalFailure({
      code: 'agent_session_operation_invalid',
      details
    })
    expect(
      mobileAgentSessionWriteNoticeText(
        agentSessionWriteNoticeParts(failure, 'composer-send'),
        translate
      )
    ).toBe(
      "Antigravity isn't available on the computer running this chat, so this chat stays on Claude. Install Antigravity there or pick another agent. Your message was not sent."
    )
  })

  it('falls back to generic agent copy with chat-host guidance when agent identities are absent', () => {
    const details = readAgentSessionRefusalDetails('agent_session_operation_invalid', {
      reason: 'pickUnavailable'
    })
    const failure = agentSessionRefusalFailure({
      code: 'agent_session_operation_invalid',
      details
    })
    expect(
      mobileAgentSessionWriteNoticeText(
        agentSessionWriteNoticeParts(failure, 'composer-send'),
        translate
      )
    ).toBe(
      "That agent isn't available on the computer running this chat, so this chat stays on its agent. Install it there or pick another agent. Your message was not sent."
    )
  })
})

describe('mobileAgentSessionWriteNoticeText earlierQueuedMessagesSent', () => {
  it.each([
    [
      { queuedCardRefusal: 'mailOwnerUnconfirmed' },
      "Some earlier queued messages were sent, but this one wasn't. Orca couldn't confirm this message is still meant for this chat. Try again."
    ],
    [
      { botFailure: { code: 'groupTurnInactive' } },
      "Some earlier queued messages were sent, but this one wasn't. This group request or member is no longer active."
    ]
  ])('says the earlier ones went and why this one did not: %o', (facts, text) => {
    const failure = agentSessionRefusalFailure({
      code: 'agent_session_operation_invalid',
      details: readAgentSessionRefusalDetails('agent_session_operation_invalid', {
        reason: 'earlierQueuedMessagesSent',
        ...facts
      })
    })
    expect(
      mobileAgentSessionWriteNoticeText(agentSessionWriteNoticeParts(failure, 'send'), translate)
    ).toBe(text)
  })
})

describe('mobileAgentSessionWriteNoticeText bot failures', () => {
  it("says a bot guard's refusal in the phone's language", () => {
    const t = vi.fn((key: string, fallback: string) =>
      key === 'bots.failures.groupTurnInactive' ? 'Translated inactive group.' : fallback
    )
    const failure = agentSessionRefusalFailure({
      code: 'agent_session_operation_invalid',
      details: readAgentSessionRefusalDetails('agent_session_operation_invalid', {
        reason: 'earlierQueuedMessagesSent',
        botFailure: { code: 'groupTurnInactive' }
      })
    })
    expect(
      mobileAgentSessionWriteNoticeText(agentSessionWriteNoticeParts(failure, 'send'), t)
    ).toBe(
      "Some earlier queued messages were sent, but this one wasn't. Translated inactive group."
    )
  })
})
