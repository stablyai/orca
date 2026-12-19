import { afterEach, describe, expect, it } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  botAutomationNamedChatGone,
  botAutomationPrecheckEnv,
  botAutomationPrecheckSessionId
} from './bot-automation-precheck-env'

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

function hostWithConversations(ids: readonly string[]): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gone check only reads getConversation.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => (ids.includes(id) ? { sessionId: id } : null)
      }
    }
  } as unknown as StructuredAgentSessionHost)
}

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

  it('injects the Home session when the named chat is gone and homeIfGone allows it', () => {
    expect(
      botAutomationPrecheckSessionId(
        { chatSessionId: 'home-session' },
        { chat: { sessionId: 'named-chat', homeIfGone: true }, home: undefined },
        true
      )
    ).toBe('home-session')
  })

  it('keeps a gone named chat when the run itself would not fall back to Home', () => {
    expect(
      botAutomationPrecheckSessionId(
        { chatSessionId: 'home-session' },
        { chat: { sessionId: 'named-chat' }, home: undefined },
        true
      )
    ).toBe('named-chat')
  })

  it('treats a named chat as gone only when the loaded store has no conversation', () => {
    expect(botAutomationNamedChatGone('named-chat')).toBe(false)
    hostWithConversations(['home-session'])
    expect(botAutomationNamedChatGone('named-chat')).toBe(true)
    expect(botAutomationNamedChatGone('home-session')).toBe(false)
  })

  it('injects Home for a deleted named chat that may fall back', () => {
    hostWithConversations(['home-session'])
    expect(
      botAutomationPrecheckEnv(
        { chatSessionId: 'home-session' },
        { chat: { sessionId: 'named-chat', homeIfGone: true } }
      )
    ).toEqual({ [ORCA_AGENT_SESSION_ID_ENV]: 'home-session' })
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
