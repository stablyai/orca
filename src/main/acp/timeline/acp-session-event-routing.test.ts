import { expect, it } from 'vitest'
import { DROID_ACP_DIALECT } from '../acp-dialects/droid-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { StructuredAgentSessionLifecycleEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { reportAcpModelOptionSwitch } from './acp-session-event-routing'

const droidOptions = (current: string): SessionConfigOption[] => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current,
    options: [
      { value: 'claude-sonnet-5-6', name: 'Sonnet 5.6' },
      { value: 'claude-opus-5-6', name: 'Opus 5.6' }
    ]
  },
  {
    id: 'thought_level',
    name: 'Thought level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value, name: value }))
  }
]

it('publishes Droid per-model effort menus after a live model switch', () => {
  const options = new AcpStructuredOptions(DROID_ACP_DIALECT)
  options.adoptConfigOptions(droidOptions('claude-opus-5-6'))
  const events: StructuredAgentSessionLifecycleEvent[] = []
  reportAcpModelOptionSwitch(
    {
      sessionId: 'droid-1',
      fence: 1,
      acquisitionGeneration: 'generation-1',
      spec: { agent: 'droid' },
      options,
      permissionModes: undefined
    },
    (event) => events.push(event)
  )

  expect(events).toHaveLength(1)
  const reported = events[0]
  expect(reported?.type).toBe('options-reported')
  if (reported?.type !== 'options-reported') {
    throw new Error('expected options-reported')
  }
  expect(
    reported.catalogListing?.models.map((model) => [
      model.id,
      model.efforts.map((choice) => choice.value),
      model.effortsKnown
    ])
  ).toEqual([
    ['claude-sonnet-5-6', [], false],
    ['claude-opus-5-6', ['low', 'medium', 'high', 'xhigh', 'max'], undefined]
  ])
})
