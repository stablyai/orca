import { expect, it, vi } from 'vitest'
import { DROID_ACP_DIALECT } from '../acp-dialects/droid-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { agentModelCatalogEntryWithSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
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

it('publishes Droid per-model effort menus after a live model switch write resolves', async () => {
  const options = new AcpStructuredOptions(DROID_ACP_DIALECT)
  options.adoptConfigOptions(droidOptions('claude-sonnet-5-6'))
  const events: StructuredAgentSessionLifecycleEvent[] = []
  const response = Promise.withResolvers<{ configOptions: SessionConfigOption[] }>()
  const setConfigOption = vi.fn(() => response.promise)
  const session = {
    sessionId: 'droid-1',
    fence: 1,
    acquisitionGeneration: 'generation-1',
    spec: { agent: 'droid' },
    options,
    permissionModes: undefined,
    connection: {
      setConfigOption,
      setModel: async () => ({})
    }
  }
  const write = applyAcpSessionOption(
    session,
    { key: 'model', value: 'claude-opus-5-6' },
    { agent: 'droid', timeoutMs: 1_000 },
    () => reportAcpModelOptionSwitch(session, (event) => events.push(event))
  )
  await vi.waitFor(() =>
    expect(setConfigOption).toHaveBeenCalledWith(
      'model',
      'claude-opus-5-6',
      undefined,
      expect.any(Function),
      1_000
    )
  )
  expect(events).toHaveLength(0)
  response.resolve({ configOptions: droidOptions('claude-opus-5-6') })
  await write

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

it('keeps learned Droid effort menus when a switch reply omits the thought-level selector', async () => {
  const stops = ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
    value,
    label: value
  }))
  const identity = { agent: 'droid', fingerprint: 'droid' }
  const previous = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    {
      origin: 'live-session',
      models: [
        { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: false, efforts: stops },
        { id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: false, efforts: stops }
      ]
    },
    'live',
    1
  )!
  const options = new AcpStructuredOptions(DROID_ACP_DIALECT)
  options.adoptConfigOptions(droidOptions('claude-sonnet-5-6'))
  const events: StructuredAgentSessionLifecycleEvent[] = []
  const session = {
    sessionId: 'droid-2',
    fence: 1,
    acquisitionGeneration: 'generation-1',
    spec: { agent: 'droid' },
    options,
    permissionModes: undefined,
    connection: {
      setConfigOption: async () => ({
        configOptions: droidOptions('claude-opus-5-6').filter(
          (option) => option.id !== 'thought_level'
        )
      }),
      setModel: async () => ({})
    }
  }
  await applyAcpSessionOption(
    session,
    { key: 'model', value: 'claude-opus-5-6' },
    { agent: 'droid', timeoutMs: 1_000 },
    () => reportAcpModelOptionSwitch(session, (event) => events.push(event))
  )
  const reported = events[0]
  expect(reported?.type).toBe('options-reported')
  if (reported?.type !== 'options-reported') {
    throw new Error('expected options-reported')
  }
  expect(
    reported.catalogListing?.models.find((model) => model.id === 'claude-opus-5-6')?.effortsKnown
  ).toBe(false)
  const saved = agentModelCatalogEntryWithSuccess(
    previous,
    identity,
    { origin: 'live-session', models: reported.catalogListing?.models ?? [] },
    'live',
    2
  )
  const opus = saved?.models.find((model) => model.id === 'claude-opus-5-6')
  expect(opus?.efforts).toEqual(stops)
  expect(opus?.effortsKnown).toBeUndefined()
})
