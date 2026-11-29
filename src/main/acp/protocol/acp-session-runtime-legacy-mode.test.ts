import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { keepAcpMode } from '../options/acp-kept-mode'
import { AcpStructuredOptions } from '../options/acp-structured-options'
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

  it('keeps the settings reported at startup through the mode write that starts the chat', async () => {
    const agent = legacyAgent((_modeId, frame) => agent.reply(frame, {}))
    const runtime = new AcpSessionRuntime(agent.stdout, agent.stdin)
    const started = await runtime.start({ cwd: '/tmp', mcpServers: [] })
    const options = new AcpStructuredOptions()
    options.adoptSession(started.response)

    await runtime.setConfigOption('mode', 'default', undefined, ({ configOptions }) =>
      options.adoptConfigOptions(configOptions)
    )

    expect(options.configOptions.map((option) => option.id)).toEqual(['model', 'mode'])
    expect(options.write('model', 'sonnet')).toEqual({
      method: 'config',
      configId: 'model',
      value: 'sonnet'
    })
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

  it('keeps every reported setting when the chat’s own mode write names only the mode', () => {
    const moved = { ...derivedMode, currentValue: 'bypass' }
    const merged = keepAcpMode([model('sonnet'), derivedMode], [moved])

    expect(merged.map((option) => [option.id, option.currentValue])).toEqual([
      ['model', 'sonnet'],
      ['mode', 'bypass']
    ])
  })

  it('still offers a model write after the chat adopts a legacy mode reply', () => {
    const options = new AcpStructuredOptions()
    options.adoptSession({
      configOptions: [
        model('deepseek'),
        {
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          type: 'select',
          currentValue: 'default',
          options: []
        }
      ]
    })
    options.adoptConfigOptions(
      keepAcpMode(options.configOptions, [{ ...derivedMode, currentValue: 'bypass' }])
    )

    expect(options.write('effort', 'high')).toEqual({
      method: 'config',
      configId: 'effort',
      value: 'high'
    })
    expect(options.configOptions.map((option) => option.id)).toEqual(['model', 'effort', 'mode'])
  })

  it('keeps the derived mode when an update names no mode, and drops what it left out', () => {
    const merged = keepAcpMode([model('deepseek'), derivedMode], [model('sonnet')])

    expect(merged.map((option) => [option.id, option.currentValue])).toEqual([
      ['model', 'sonnet'],
      ['mode', 'default']
    ])
  })

  it("lets an agent's own mode select replace the derived one", () => {
    const own = { ...derivedMode, _meta: undefined }
    const merged = keepAcpMode([derivedMode], [own])

    expect(merged).toHaveLength(1)
    expect(merged[0]).toBe(own)
  })
})
