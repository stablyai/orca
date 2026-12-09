import { describe, expect, it } from 'vitest'
import { parseOpenCodeConfiguredModel } from './opencode-configured-model'

describe('parseOpenCodeConfiguredModel', () => {
  it('reads the effective model and its provider display name', () => {
    const output = JSON.stringify([
      {
        type: 'document',
        info: {
          providers: { 'opencode-go': { name: 'OpenCode Go' } }
        }
      },
      {
        type: 'document',
        path: '/tmp/opencode.json',
        info: {
          model: { providerID: 'opencode-go', model: 'deepseek-v4.1-flash', variant: 'max' }
        }
      }
    ])

    expect(parseOpenCodeConfiguredModel(output)).toEqual({
      providerID: 'opencode-go',
      modelID: 'deepseek-v4.1-flash',
      variant: 'max',
      providerName: 'OpenCode Go'
    })
  })

  it('accepts a provider/model#variant reference and the last model wins', () => {
    const output = JSON.stringify([
      { type: 'document', info: { model: 'anthropic/claude-sonnet-4-5' } },
      { type: 'document', info: { model: 'opencode-go/deepseek-v4.1-flash#max' } }
    ])

    expect(parseOpenCodeConfiguredModel(output)).toEqual({
      providerID: 'opencode-go',
      modelID: 'deepseek-v4.1-flash',
      variant: 'max',
      providerName: 'opencode-go'
    })
  })

  it('rejects output without a resolved model', () => {
    expect(parseOpenCodeConfiguredModel('[]')).toBeNull()
    expect(parseOpenCodeConfiguredModel('not json')).toBeNull()
    expect(
      parseOpenCodeConfiguredModel(JSON.stringify([{ type: 'document', info: {} }]))
    ).toBeNull()
  })
})
