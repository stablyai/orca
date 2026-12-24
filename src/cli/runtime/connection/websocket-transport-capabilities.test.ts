import { describe, expect, it } from 'vitest'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../shared/bot-runtime-capabilities'
import { CLI_CLIENT_CAPABILITIES, clientCapabilitiesFor } from './websocket-transport'

describe('the paired CLI', () => {
  // Without it a paired host prints Waiting items as in_progress, and the agent is misled.
  it('reads Waiting items', () => {
    expect(CLI_CLIENT_CAPABILITIES).toContain(BOTS_ITEM_WAITING_CAPABILITY)
  })

  it('declares support for connector chat origins', () => {
    expect(CLI_CLIENT_CAPABILITIES).toContain(BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY)
  })

  it('declares structured-session capabilities for agent.focus without widening unrelated methods', () => {
    const focusCaps = clientCapabilitiesFor('agent.focus')
    expect(focusCaps).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    expect(focusCaps).toContain(CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)

    const otherCaps = clientCapabilitiesFor('worktree.list')
    expect(otherCaps).not.toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
  })
})
