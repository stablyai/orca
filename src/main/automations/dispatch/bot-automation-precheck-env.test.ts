import { describe, expect, it } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  botAutomationPrecheckEnv,
  botAutomationPrecheckSessionId
} from './bot-automation-precheck-env'

describe('bot automation precheck session', () => {
  it('prefers the automation’s named chat over Home', () => {
    expect(
      botAutomationPrecheckSessionId(
        { chatSessionId: 'home-session' },
        { chat: { sessionId: 'named-chat' }, home: undefined }
      )
    ).toBe('named-chat')
  })

  it('falls back to the owner Home when no chat is named', () => {
    expect(botAutomationPrecheckSessionId({ chatSessionId: 'home-session' }, {})).toBe(
      'home-session'
    )
  })

  it('injects ORCA_AGENT_SESSION_ID when a session is known', () => {
    expect(botAutomationPrecheckEnv({ chatSessionId: 'home-session' }, {})).toEqual({
      [ORCA_AGENT_SESSION_ID_ENV]: 'home-session'
    })
  })

  it('omits env when the bot has no Home yet', () => {
    expect(botAutomationPrecheckEnv({ chatSessionId: null }, {})).toBeUndefined()
  })
})
