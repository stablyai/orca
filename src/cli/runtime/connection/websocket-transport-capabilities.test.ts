import { describe, expect, it } from 'vitest'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { CLI_CLIENT_CAPABILITIES, clientCapabilitiesFor } from './websocket-transport'

describe('the paired CLI', () => {
  // Without it a paired host prints Waiting items as in_progress, and the agent is misled.
  it('reads Waiting items', () => {
    expect(CLI_CLIENT_CAPABILITIES).toContain(BOTS_ITEM_WAITING_CAPABILITY)
  })

  it('advertises structured chat capabilities for explicit --surface chat launches without changing default launches', () => {
    for (const method of ['agent.launch', 'agent.launchReplay']) {
      const chatCaps = clientCapabilitiesFor(method, { agent: 'grok', surface: 'chat' })
      expect(chatCaps).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
      expect(chatCaps).toContain(CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
      expect(chatCaps).toContain(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)
      expect(chatCaps).toContain(PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY)

      for (const params of [{ agent: 'grok' }, { agent: 'grok', surface: 'terminal' }, undefined]) {
        const caps = clientCapabilitiesFor(method, params)
        expect(caps).not.toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
        expect(caps).not.toContain(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)
      }
    }
  })
})
