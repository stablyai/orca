import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSessionRuntime } from './acp-session-runtime'

const setModeParams = z.object({ modeId: z.string() })
const setConfigParams = z.object({ configId: z.string(), value: z.string() })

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
      { id: 'model', category: 'model', currentValue: 'deepseek' },
      { id: 'mode', category: 'mode', currentValue: 'bypass' }
    ])
    agent.close()
  })

  it('answers a mode write with the options the agent reported last, not its startup ones', async () => {
    const agent = legacyAgent((_modeId, frame) => agent.reply(frame, {}))
    agent.on('session/set_config_option', (frame) => {
      const { configId, value } = setConfigParams.parse(frame.params)
      agent.reply(frame, {
        configOptions: [
          {
            id: configId,
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: value,
            options: []
          }
        ]
      })
    })
    const runtime = new AcpSessionRuntime(agent.stdout, agent.stdin)
    await runtime.start({ cwd: '/tmp', mcpServers: [] })
    await runtime.setConfigOption('model', 'sonnet')

    const reply = await runtime.setConfigOption('mode', 'bypass')

    expect(reply.configOptions).toMatchObject([
      { id: 'model', category: 'model', currentValue: 'sonnet' },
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
