import { describe, expect, it } from 'vitest'
import { resolveOpenCodeLaunchModelConfig } from './opencode-launch-model-config'

describe('resolveOpenCodeLaunchModelConfig', () => {
  it('serializes the effort as a #variant on root and primary agent, and rejects unsafe or root-only variants', () => {
    const config = resolveOpenCodeLaunchModelConfig({
      configContent: '{"agents":{"build":{"steps":3}}}',
      primaryAgent: 'build',
      model: 'openai/gpt-6.3-astra',
      effort: 'xhigh'
    })
    expect(JSON.parse(config ?? 'null')).toEqual({
      model: 'openai/gpt-6.3-astra#xhigh',
      agents: { build: { steps: 3, model: 'openai/gpt-6.3-astra#xhigh' } }
    })

    // `default` omits the variant suffix and does not require primary-agent discovery.
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        model: 'openai/gpt-6.3-astra',
        effort: 'default'
      })
    ).toBe('{"model":"openai/gpt-6.3-astra"}')

    // Non-default effort without primaryAgent would be stripped on fresh 2.x sessions.
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        model: 'openai/gpt-6.3-astra',
        effort: 'high'
      })
    ).toBeNull()

    // Reject variant separator injection in effort or pre-suffixed model combined with effort.
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        primaryAgent: 'build',
        model: 'openai/gpt-6.3-astra',
        effort: 'high#max'
      })
    ).toBeNull()
    expect(
      resolveOpenCodeLaunchModelConfig({
        configContent: undefined,
        primaryAgent: 'build',
        model: 'openai/gpt-6.3-astra#high',
        effort: 'default'
      })
    ).toBeNull()
  })
})
