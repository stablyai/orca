import { describe, expect, it } from 'vitest'
import { resolveOpenCodeLaunchModelConfig } from './opencode-launch-model-config'

describe('resolveOpenCodeLaunchModelConfig', () => {
  it('selects the effort as the model variant for the root and primary agent', () => {
    const config = resolveOpenCodeLaunchModelConfig({
      configContent: '{"agents":{"build":{"steps":3}}}',
      primaryAgent: 'build',
      model: 'openai/gpt-5.5',
      effort: 'xhigh'
    })
    expect(JSON.parse(config ?? 'null')).toEqual({
      model: 'openai/gpt-5.5#xhigh',
      agents: { build: { steps: 3, model: 'openai/gpt-5.5#xhigh' } }
    })
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        model: 'openai/gpt-5.5',
        effort: 'default'
      })
    ).toBe('{"model":"openai/gpt-5.5"}')
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        model: 'openai/gpt-5.5',
        effort: 'high'
      })
    ).toBeNull()
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        primaryAgent: 'build',
        model: 'openai/gpt-5.5',
        effort: 'high#max'
      })
    ).toBeNull()
  })
})
