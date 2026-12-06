import { describe, expect, it } from 'vitest'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { CLI_CLIENT_CAPABILITIES, clientCapabilitiesFor } from './websocket-transport'

describe('the paired CLI', () => {
  // Without it a paired host prints Waiting items as in_progress, and the agent is misled.
  it('reads Waiting items', () => {
    expect(CLI_CLIENT_CAPABILITIES).toContain(BOTS_ITEM_WAITING_CAPABILITY)
  })

  it.each(['agent.launch', 'agent.launchReplay'])(
    'advertises structured chat capabilities on %s for older paired hosts',
    (method) => {
      const capabilities = clientCapabilitiesFor(method)
      expect(capabilities).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
      expect(capabilities).toContain(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)
      expect(capabilities).toContain(PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY)
    }
  )
})
