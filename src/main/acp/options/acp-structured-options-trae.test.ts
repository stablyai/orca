import { describe, expect, it } from 'vitest'
import { AcpStructuredOptions } from './acp-structured-options'
import { TRAE_ACP_DIALECT } from '../acp-dialects/trae-dialect'
import { TRAE_LAUNCH_SPEC } from '../../trae/trae-acp-launch-spec'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { structuredAgentSessionShownSnapshot } from '../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredAgentSessionSeedCatalog } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../shared/agent-session/options/structured-agent-session-options'

const MODELS = {
  currentModelId: 'Kimi-K3.1-Pro/max/high',
  availableModels: [
    { modelId: 'Kimi-K3.1-Pro/low', name: 'Kimi-K3.1-Pro (low)' },
    { modelId: 'Kimi-K3.1-Pro/high', name: 'Kimi-K3.1-Pro (high)' },
    { modelId: 'Kimi-K3.1-Pro/xhigh', name: 'Kimi-K3.1-Pro (xhigh)' },
    { modelId: 'Kimi-K3.1-Pro/max/low', name: 'Kimi-K3.1-Pro (low, max)' },
    { modelId: 'Kimi-K3.1-Pro/max/high', name: 'Kimi-K3.1-Pro (high, max)' },
    { modelId: 'Kimi-K3.1-Pro/max/xhigh', name: 'Kimi-K3.1-Pro (xhigh, max)' },
    { modelId: 'Doubao-Seed-2.1-pro/low', name: 'Doubao-Seed-2.1-Pro (low)' },
    { modelId: 'Doubao-Seed-2.1-pro/high', name: 'Doubao-Seed-2.1-Pro (high)' },
    { modelId: 'Doubao_1_6', name: 'Doubao-Seed-Code' }
  ]
}

const CONFIG_OPTIONS: SessionConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'Kimi-K3.1-Pro',
    options: [
      { value: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro' },
      { value: 'Doubao-Seed-2.1-pro', name: 'Doubao-Seed-2.1-Pro' },
      { value: 'Doubao_1_6', name: 'Doubao-Seed-Code' }
    ]
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Xhigh' }
    ]
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' }
    ]
  }
]

function readOptions() {
  const options = new AcpStructuredOptions(TRAE_ACP_DIALECT)
  options.adoptSession({ models: MODELS, configOptions: CONFIG_OPTIONS }, 'loaded')
  return options
}

describe('TRAE model variants', () => {
  it('lists Standard and Max rows with their effort levels', () => {
    const read = readOptions().read()
    expect(read.current).toEqual({
      model: 'Kimi-K3.1-Pro/max',
      effort: 'high',
      confirmed: ['model', 'effort']
    })
    expect(
      read.models.map(({ id, label, efforts }) => ({
        id,
        label,
        efforts: efforts.map((effort) => effort.value)
      }))
    ).toEqual([
      { id: 'Kimi-K3.1-Pro', label: 'Kimi-K3.1-Pro', efforts: ['low', 'high', 'xhigh'] },
      {
        id: 'Kimi-K3.1-Pro/max',
        label: 'Kimi-K3.1-Pro (Max)',
        efforts: ['low', 'high', 'xhigh']
      },
      {
        id: 'Doubao-Seed-2.1-pro',
        label: 'Doubao-Seed-2.1-Pro',
        efforts: ['low', 'high']
      },
      { id: 'Doubao_1_6', label: 'Doubao-Seed-Code', efforts: [] }
    ])
  })

  it('composes session model ids for model and effort picks', () => {
    const options = readOptions()
    expect(options.write('model', 'Kimi-K3.1-Pro')).toEqual({
      method: 'model',
      modelId: 'Kimi-K3.1-Pro/high'
    })
    expect(options.write('model', 'Doubao_1_6')).toEqual({
      method: 'model',
      modelId: 'Doubao_1_6'
    })
    expect(options.write('effort', 'low')).toEqual({
      method: 'model',
      modelId: 'Kimi-K3.1-Pro/max/low'
    })
    expect(options.write('effort', 'xhigh')).toEqual({
      method: 'model',
      modelId: 'Kimi-K3.1-Pro/max/xhigh'
    })
    expect(options.write('effort', 'medium')).toBeNull()
    expect(options.write('model', 'Kimi-K3.1-Pro/xhigh')).toEqual({
      method: 'model',
      modelId: 'Kimi-K3.1-Pro/xhigh'
    })
    expect(options.write('model', 'Kimi-K3.1-Pro/max/xhigh')).toEqual({
      method: 'model',
      modelId: 'Kimi-K3.1-Pro/max/xhigh'
    })
  })

  it('accepts Plan as a native interaction mode', () => {
    const options = readOptions()
    expect(options.write('interactionMode', 'plan')).toEqual({
      method: 'config',
      configId: 'mode',
      value: 'plan'
    })
    expect(
      acpStructuredAgentDefinition(TRAE_LAUNCH_SPEC).restingOptions.acceptsKey('interactionMode')
    ).toBe(true)
  })

  it('normalizes a saved full variant to its row and effort', () => {
    expect(
      TRAE_ACP_DIALECT.listedSelection?.({ model: 'Kimi-K3.1-Pro/max/xhigh' }, [
        { id: 'Kimi-K3.1-Pro/max', efforts: [] }
      ])
    ).toEqual({ model: 'Kimi-K3.1-Pro/max', effort: 'xhigh' })
    expect(
      TRAE_ACP_DIALECT.listedSelection?.({ model: 'Kimi-K3.1-Pro/max', effort: 'high' }, [
        { id: 'Kimi-K3.1-Pro/max', efforts: [] }
      ])
    ).toEqual({ model: 'Kimi-K3.1-Pro/max', effort: 'high' })
    expect(
      TRAE_ACP_DIALECT.listedSelection?.({ model: 'Kimi-K3.1-Pro/max/xhigh', effort: 'low' }, [
        { id: 'Kimi-K3.1-Pro/max', efforts: [] }
      ])
    ).toEqual({ model: 'Kimi-K3.1-Pro/max', effort: 'low' })
  })

  it('builds a reasoning effort control for the live model', () => {
    const read = readOptions().read()
    const state = applyStructuredAgentSessionOptions(
      createStructuredAgentSessionOptionState('trae'),
      structuredAgentSessionSeedCatalog('trae'),
      { models: read.models, current: read.current },
      { newLaunch: false }
    )
    const snapshot = structuredAgentSessionShownSnapshot(state)
    expect(snapshot.find((descriptor) => descriptor.id === 'effort')?.kind).toMatchObject({
      type: 'select',
      currentValue: 'high'
    })
    expect(snapshot.find((descriptor) => descriptor.id === 'model')?.kind).toMatchObject({
      type: 'select',
      currentValue: 'Kimi-K3.1-Pro/max'
    })
  })
})
