import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpWithKeptMode } from '../options/acp-select-choices'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSessionRuntime } from './acp-session-runtime'

const setModeParams = z.object({ modeId: z.string() })

/** Command Code: its modes live only in the legacy `modes` list, and it rejects a `mode` config. */
function legacyAgent(
  onSetMode: (modeId: string, frame: Parameters<AcpScriptedAgent['reply']>[0]) => void
) {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 'legacy-1',
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Standard' },
          { id: 'bypass', name: 'Bypass Permissions' }
        ]
      },
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'deepseek',
          options: []
        }
      ]
    })
  )
  agent.on('session/set_mode', (frame) =>
    onSetMode(setModeParams.parse(frame.params).modeId, frame)
  )
  return agent
}

describe('legacy session modes', () => {
  it('writes a listed mode through session/set_mode, not session/set_config_option', async () => {
    const written: string[] = []
    const agent = legacyAgent((modeId, frame) => {
      written.push(modeId)
      agent.reply(frame, {})
    })
    const runtime = new AcpSessionRuntime(agent.stdout, agent.stdin)
    await runtime.start({ cwd: '/tmp', mcpServers: [] })

    const reply = await runtime.setConfigOption('mode', 'bypass')
    // A later pick takes the same seam: the reply's own mode option is not the agent's.
    await runtime.setConfigOption('mode', 'default')

    expect(written).toEqual(['bypass', 'default'])
    expect(agent.frames.some((frame) => frame.method === 'session/set_config_option')).toBe(false)
    expect(reply.configOptions).toMatchObject([
      { id: 'mode', category: 'mode', currentValue: 'bypass' }
    ])
    agent.close()
  })

  it('gives up on an unanswered mode write at the caller deadline', async () => {
    const agent = legacyAgent(() => {})
    const runtime = new AcpSessionRuntime(agent.stdout, agent.stdin)
    await runtime.start({ cwd: '/tmp', mcpServers: [] })

    await expect(
      runtime.setConfigOption('mode', 'bypass', undefined, undefined, 50)
    ).rejects.toBeTruthy()
    agent.close()
  })
})

describe('config options with a derived mode', () => {
  const derivedMode: SessionConfigOption = {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    _meta: { orcaLegacyMode: true },
    options: []
  }
  const model = (currentValue: string): SessionConfigOption => ({
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue,
    options: []
  })

  it('keeps the derived mode when an update names no mode, and drops what it left out', () => {
    const merged = acpWithKeptMode([model('deepseek'), derivedMode], [model('sonnet')])

    expect(merged.map((option) => [option.id, option.currentValue])).toEqual([
      ['model', 'sonnet'],
      ['mode', 'default']
    ])
  })

  it("lets an agent's own mode select replace the derived one", () => {
    const own = { ...derivedMode, _meta: undefined }
    const merged = acpWithKeptMode([derivedMode], [own])

    expect(merged).toHaveLength(1)
    expect(merged[0]).toBe(own)
  })
})
