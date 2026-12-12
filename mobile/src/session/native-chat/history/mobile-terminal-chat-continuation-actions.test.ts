import { describe, expect, it } from 'vitest'
import {
  STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { MobileSessionTab } from '../../tabs/mobile-session-tabs'
import { resolveMobileTerminalChatContinuation } from './mobile-terminal-chat-continuation-actions'

const V1_4_287_CAPABILITIES = [
  SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY
]

function makeTerminalTab(agentType: 'copilot' | 'pi'): MobileSessionTab {
  return {
    type: 'terminal',
    id: `tab-${agentType}`,
    isActive: true,
    title: agentType,
    terminal: `pty-${agentType}`,
    agentStatus: {
      agentType,
      paneKey: `pane-${agentType}`,
      state: 'done',
      prompt: '',
      updatedAt: 1,
      stateStartedAt: 1,
      stateHistory: [],
      worktreeId: 'wt-1',
      providerSession: { key: 'session_id', id: `session-${agentType}` }
    }
  }
}

describe('resolveMobileTerminalChatContinuation', () => {
  it('hides Copilot continuation on a v1.4.287 host while keeping non-Copilot adopting agents available', () => {
    expect(
      resolveMobileTerminalChatContinuation({
        tab: makeTerminalTab('copilot'),
        hostCapabilities: V1_4_287_CAPABILITIES
      })
    ).toBeNull()

    expect(
      resolveMobileTerminalChatContinuation({
        tab: makeTerminalTab('pi'),
        hostCapabilities: V1_4_287_CAPABILITIES
      })
    ).toMatchObject({
      agent: 'pi',
      providerSessionId: 'session-pi',
      paneKey: 'pane-pi'
    })
  })

  it('offers Copilot continuation once the host advertises copilot-resume', () => {
    expect(
      resolveMobileTerminalChatContinuation({
        tab: makeTerminalTab('copilot'),
        hostCapabilities: [
          ...V1_4_287_CAPABILITIES,
          STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY
        ]
      })
    ).toMatchObject({
      agent: 'copilot',
      providerSessionId: 'session-copilot',
      paneKey: 'pane-copilot'
    })
  })
})
