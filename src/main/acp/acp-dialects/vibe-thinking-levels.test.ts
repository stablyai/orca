import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { VIBE_ACP_DIALECT } from './vibe-dialect'

// As vibe-acp 3.1.5 and 3.2.0 answer session/new.
function vibeOptions(release: '3.1.5' | '3.2.0'): SessionConfigOption[] {
  const levels = (thinking_levels: string[]) =>
    release === '3.2.0' ? { _meta: { thinking_levels } } : {}
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'mistral-large-4-0',
      options: [
        {
          value: 'mistral-large-4-0',
          name: 'Mistral Large 4',
          ...levels(['low', 'medium', 'high'])
        },
        { value: 'mistral-medium-3.5', name: 'Mistral Medium 3.5', ...levels(['off', 'high']) }
      ]
    },
    {
      id: 'thinking',
      name: 'Thinking',
      category: release === '3.2.0' ? 'thought_level' : 'thinking',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' }
      ]
    }
  ]
}

function opened(release: '3.1.5' | '3.2.0'): AcpStructuredOptions {
  const options = new AcpStructuredOptions(VIBE_ACP_DIALECT)
  options.adoptSession({ configOptions: vibeOptions(release) }, 'new')
  return options
}

describe('Vibe thinking levels', () => {
  it.each(['3.1.5', '3.2.0'] as const)('offers and writes the running model levels on %s', (v) => {
    const options = opened(v)
    const { models, current } = options.read()
    expect(current.effort).toBe('high')
    expect(models[0]?.efforts.map(({ value }) => value)).toEqual(['low', 'medium', 'high'])
    expect(options.write('effort', 'low')).toEqual({
      method: 'config',
      configId: 'thinking',
      value: 'low'
    })
    expect(options.refusesEffort('off')).toBe(true)
  })

  it('lists another model levels only when the release advertises them', () => {
    expect(opened('3.2.0').read().models[1]?.efforts).toEqual([
      { value: 'off', label: 'Off' },
      { value: 'high', label: 'High' }
    ])
    expect(opened('3.1.5').read().models[1]).toMatchObject({ efforts: [], effortsKnown: false })
  })
})
