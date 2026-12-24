import { describe, expect, it, vi } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { AgentConversationRefusal } from '../../../runtime/agent-conversations/agent-conversation-refusal'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '../../../../shared/agent-conversations/agent-conversation-contracts'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const PLUGIN_ID = 'acme.focus-test'

function makeServices(options: {
  withRenderer?: boolean
  rpcImpl?: (method: string, params: unknown) => Promise<unknown>
}) {
  const runtimeRpc = vi.fn(
    options.rpcImpl ??
      (async () => ({
        orcaSessionId: SESSION_ID,
        sessionId: SESSION_ID,
        worktreeId: 'wt-1',
        focused: true,
        scrolledToMessage: false
      }))
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.focus reads only renderer and runtimeRpc.
  const services = {
    renderer: options.withRenderer === false ? null : {},
    runtimeRpc
  } as unknown as PluginHostServices
  const audit = { record: vi.fn(async () => {}) }
  return { services, runtimeRpc, audit }
}

describe('plugin host API agent.focus', () => {
  it('forwards sessionId and optional messageId with host navigation and records audit summary', async () => {
    const { services, runtimeRpc, audit } = makeServices({
      rpcImpl: async () => ({
        orcaSessionId: SESSION_ID,
        sessionId: SESSION_ID,
        worktreeId: 'wt-1',
        focused: true,
        scrolledToMessage: true
      })
    })

    const outcome = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: `orca_session_id:${SESSION_ID}`, messageId: 'msg-99' },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })

    expect(outcome).toEqual({
      ok: true,
      value: { focused: true, scrolledToMessage: true }
    })
    expect(runtimeRpc).toHaveBeenCalledWith(
      'agent.focus',
      { id: `orca_session_id:${SESSION_ID}`, messageId: 'msg-99', navigation: 'host' },
      expect.any(Object)
    )
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'agent.focus',
        summary: `session=orca_session_id:${SESSION_ID} message=msg-99`,
        outcome: 'ok'
      })
    )
  })

  it('rejects unknown fields and malformed messageId via strict zod schema', async () => {
    const { services, audit } = makeServices({})

    const unknownField = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID, extra: true },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })
    expect(unknownField).toMatchObject({ ok: false, code: 'invalid_params' })

    const badMessageId = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID, messageId: 'bad\nid' },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })
    expect(badMessageId).toMatchObject({ ok: false, code: 'invalid_params' })
  })

  it('enforces workspace:write capability, worker-only surface, and desktop renderer presence', async () => {
    const { services, audit } = makeServices({})

    const denied = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID },
      surface: 'worker',
      grantedCapabilities: ['workspace:read'],
      services,
      audit
    })
    expect(denied).toMatchObject({ ok: false, code: 'capability_denied' })

    const panelDenied = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID },
      surface: 'panel',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })
    expect(panelDenied).toMatchObject({ ok: false, code: 'not_permitted' })

    const headless = makeServices({ withRenderer: false })
    const unavailable = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services: headless.services,
      audit: headless.audit
    })
    expect(unavailable).toMatchObject({ ok: false, code: 'unavailable' })
    expect(headless.runtimeRpc).not.toHaveBeenCalled()
  })

  it('maps runtime agent refusals to clean plugin error messages', async () => {
    const { services, audit } = makeServices({
      rpcImpl: async () => {
        throw new AgentConversationRefusal(
          AGENT_CONVERSATION_REFUSAL_CODES.terminalUnsupported,
          'internal terminal refusal'
        )
      }
    })

    const outcome = await executePluginHostCall({
      pluginId: PLUGIN_ID,
      method: 'agent.focus',
      params: { sessionId: SESSION_ID },
      surface: 'worker',
      grantedCapabilities: ['workspace:write'],
      services,
      audit
    })
    expect(outcome).toEqual({
      ok: false,
      code: 'action_failed',
      error: 'agent.focus only focuses native chat sessions; use terminal.focus for terminal agents'
    })
  })
})
