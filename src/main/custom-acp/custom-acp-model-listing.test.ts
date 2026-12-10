import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { CUSTOM_ACP_LAUNCH_SPEC } from './custom-acp-launch-spec'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const MODEL_OPTION: SessionConfigOption = {
  id: 'model',
  name: 'Model',
  type: 'select',
  category: 'model',
  currentValue: 'fast',
  options: [
    { value: 'fast', name: 'Fast' },
    { value: 'deep', name: 'Deep' }
  ]
}

function fakeAgent(options: { deletes: boolean; configOptions: SessionConfigOption[] }) {
  const calls: string[] = []
  const connection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: options.deletes ? { sessionCapabilities: { delete: {} } } : {}
    }),
    start: async () => {
      calls.push('session/new')
      return {
        kind: 'new' as const,
        sessionId: 'probe-1',
        response: { sessionId: 'probe-1', configOptions: options.configOptions }
      }
    },
    setConfigOption: async () => ({ configOptions: options.configOptions }),
    deleteSession: async (sessionId: string) => {
      calls.push(`session/delete ${sessionId}`)
      return {}
    },
    close: async () => {
      calls.push('close')
      return true
    },
    onExit: (handler: () => void) => handler()
  }
  return { calls, connection }
}

async function listWith(agent: ReturnType<typeof fakeAgent>) {
  const home = await mkdtemp(join(tmpdir(), 'orca-custom-acp-models-'))
  roots.push(home)
  const probe = createAcpModelCatalogProbe(CUSTOM_ACP_LAUNCH_SPEC, {
    dataDirectory: home,
    homePath: home,
    resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveCommand: () => '/usr/local/bin/my-acp-agent',
    probeVersion: async () => ({ version: '1.0.0' }),
    connectSession: () => agent.connection
  })
  return probe({ variable: 'ORCA_ACP_AGENT_HOME', path: home }, { workspacePath: home })
}

describe('Custom ACP agent model listing', () => {
  it("lists the agent's model config option and deletes the session it opened", async () => {
    const agent = fakeAgent({ deletes: true, configOptions: [MODEL_OPTION] })
    const result = await listWith(agent)
    expect(result.models.map((model) => model.id)).toEqual(['fast', 'deep'])
    expect(agent.calls).toEqual(['session/new', 'session/delete probe-1', 'close'])
  })

  it('opens no session in an agent that cannot delete one', async () => {
    const agent = fakeAgent({ deletes: false, configOptions: [MODEL_OPTION] })
    await expect(listWith(agent)).rejects.toThrow('cannot delete a session')
    expect(agent.calls).toEqual(['close'])
  })

  it('deletes the session and lists nothing when the agent offers no models', async () => {
    const agent = fakeAgent({ deletes: true, configOptions: [] })
    await expect(listWith(agent)).rejects.toThrow('listed no models')
    expect(agent.calls).toEqual(['session/new', 'session/delete probe-1', 'close'])
  })
})
