import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getConversation, getHost } = vi.hoisted(() => ({
  getConversation: vi.fn(),
  getHost: vi.fn()
}))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: getHost
}))

import { PLUGIN_SESSION_ACTIVITY_HANDLERS } from './plugin-host-session-activity'
import { executePluginHostCall } from './plugin-host-methods'

describe('agent.readSessionActivity', () => {
  beforeEach(() => {
    getConversation.mockReset()
    getHost.mockReset()
    getHost.mockReturnValue({ deps: { store: { getRecord: getConversation } } })
  })

  it('returns each local conversation creation time and leaves unavailable records unknown', async () => {
    const local = { executionHostId: 'local', wslDistro: null }
    getConversation.mockImplementation((id: string) => {
      switch (id) {
        case 'session_a':
          return { createdAt: 1000, location: local, updatedAt: 9000 }
        case 'session_b':
          return { createdAt: 2000, location: local, lastTurn: { at: 9999 } }
        case 'legacy_id':
          return { location: local }
        case 'remote_id':
          return { createdAt: 3000, location: { executionHostId: 'ssh:other', wslDistro: null } }
        case 'wsl_id_1':
          return { createdAt: 4000, location: { executionHostId: 'local', wslDistro: 'Ubuntu' } }
        default:
          return null
      }
    })
    const handler = PLUGIN_SESSION_ACTIVITY_HANDLERS['agent.readSessionActivity']
    async function read(orcaSessionId: string) {
      const prepared = handler.prepare({ orcaSessionId })
      if (!prepared.ok) {
        throw new Error(prepared.issue)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This read-only handler does not access its context.
      return prepared.execute({} as never)
    }
    expect(await read('session_a')).toEqual({ value: { createdAt: 1000 } })
    expect(await read('session_b')).toEqual({ value: { createdAt: 2000 } })
    expect(await read('legacy_id')).toEqual({ value: { createdAt: null } })
    expect(await read('remote_id')).toEqual({ value: { createdAt: null } })
    expect(await read('wsl_id_1')).toEqual({ value: { createdAt: null } })
    expect(await read('missing_id')).toEqual({ value: { createdAt: null } })
    getHost.mockReturnValue(null)
    expect(await read('session_a')).toEqual({ value: { createdAt: null } })
    expect(handler.prepare({ orcaSessionId: '' }).ok).toBe(false)
  })

  it('requires agent:read on the public host call', async () => {
    getConversation.mockReturnValue({
      createdAt: 1234,
      location: { executionHostId: 'local', wslDistro: null }
    })
    const input = {
      pluginId: 'example.test',
      method: 'agent.readSessionActivity',
      params: { orcaSessionId: 'session_a' },
      surface: 'worker' as const,
      grantedCapabilities: [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This read-only handler does not access services.
      services: {} as never
    }
    const result = await executePluginHostCall(input)
    expect(result.ok).toBe(false)
    expect(result).toMatchObject({ code: 'capability_denied' })
    expect(getConversation).not.toHaveBeenCalled()
    expect(await executePluginHostCall({ ...input, grantedCapabilities: ['agent:read'] })).toEqual({
      ok: true,
      value: { createdAt: 1234 }
    })
  })
})
