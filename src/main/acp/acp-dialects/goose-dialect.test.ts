import { describe, expect, it } from 'vitest'
import { GOOSE_ACP_DIALECT } from './goose-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { reportAcpModelOptionSwitch } from '../timeline/acp-session-event-routing'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { StructuredAgentSessionLifecycleEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

const MODELS = ['gpt-5.2', 'claude-sonnet-4-5'] as const

function gooseConfigOptions(model: string): SessionConfigOption[] {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: MODELS.map((value) => ({ value, name: value }))
    },
    {
      id: 'thinking_effort',
      name: 'Thinking effort',
      category: 'thought_level',
      type: 'select',
      currentValue: 'off',
      options: ['off', 'low', 'medium', 'high', 'max'].map((value) => ({
        value,
        name: value
      }))
    }
  ]
}

describe('GOOSE_ACP_DIALECT', () => {
  it('reports refreshed effort choices after a live model switch', async () => {
    const options = new AcpStructuredOptions(GOOSE_ACP_DIALECT)
    options.adoptSession({ configOptions: gooseConfigOptions('gpt-5.2') }, 'new')
    const writes: [string, string][] = []
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        writes.push([configId, value])
        return { configOptions: gooseConfigOptions(value) }
      },
      setModel: async () => ({})
    }
    const events: StructuredAgentSessionLifecycleEvent[] = []
    const session = {
      spec: { agent: 'goose' },
      options,
      connection,
      sessionId: 'chat-1',
      fence: 1,
      acquisitionGeneration: 'g1',
      permissionModes: undefined
    }
    await applyAcpSessionOption(
      session,
      { key: 'model', value: 'claude-sonnet-4-5' },
      { agent: 'goose', timeoutMs: 5_000 },
      () => reportAcpModelOptionSwitch(session, (event) => events.push(event))
    )

    expect(writes).toEqual([['model', 'claude-sonnet-4-5']])
    expect(events).toHaveLength(1)
    const reported = events[0]
    if (!reported || reported.type !== 'options-reported') {
      throw new Error('expected an options-reported event')
    }
    expect(reported).toMatchObject({
      sessionId: 'chat-1',
      fence: 1,
      acquisitionGeneration: 'g1',
      reportedOptions: { model: 'claude-sonnet-4-5', effort: 'off' }
    })
    expect(
      reported.catalogListing?.models
        .find((model) => model.id === 'claude-sonnet-4-5')
        ?.efforts.map((choice) => choice.value)
    ).toEqual(['off', 'low', 'medium', 'high', 'max'])
  })
})
