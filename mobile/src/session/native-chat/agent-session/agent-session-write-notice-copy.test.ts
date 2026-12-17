import { describe, expect, it } from 'vitest'
import { readAgentSessionRefusalDetails } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-details'
import { agentSessionWriteNoticeParts } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalFailure } from '../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { translate } from '../../../i18n/mobile-i18n'
import { mobileAgentSessionWriteNoticeText } from './agent-session-write-notice-copy'

it('explains why Resume was refused instead of suggesting a host update', () => {
  const code = 'structured_agent_session_unsupported'
  const details = readAgentSessionRefusalDetails(code, { reason: 'automaticQueueDisabled' })
  const parts = agentSessionWriteNoticeParts(
    agentSessionRefusalFailure({ code, details }),
    'command'
  )
  expect(mobileAgentSessionWriteNoticeText(parts, translate, 'Update Orca')).toBe(
    'Device policy prevents automatic sending. Send each queued message manually.'
  )
})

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
