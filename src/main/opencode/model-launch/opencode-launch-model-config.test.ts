import { expect, it } from 'vitest'
import { resolveOpenCodeLaunchModelConfig } from './opencode-launch-model-config'

const model = 'openai/gpt-5'

function resolveWithoutPrimaryAgent(config: object, effort?: string): unknown {
  const content = resolveOpenCodeLaunchModelConfig({
    configContent: JSON.stringify(config),
    model,
    effort
  })
  return content === null ? null : JSON.parse(content)
}

// OpenCode drops a legacy entry's permission denies when a native entry has the same name.
it.each(['agent', 'mode'])('adds no native build entry over a legacy %s.build', (key) => {
  const config = { [key]: { build: { permission: { edit: 'deny' } } } }
  expect(resolveWithoutPrimaryAgent(config)).toEqual({ ...config, model })
})

it('keeps the native build permissions when it replaces the model', () => {
  const permissions = [{ action: 'edit', resource: '*', effect: 'deny' }]
  expect(
    resolveWithoutPrimaryAgent({ agents: { build: { model: 'other/model', permissions } } })
  ).toEqual({ model, agents: { build: { model, permissions } } })
})

it('sets the effort variant on the default build agent when no primary agent is known', () => {
  expect(
    resolveWithoutPrimaryAgent({ agents: { plan: { model: 'other/model' } } }, 'high')
  ).toEqual({
    model: `${model}#high`,
    agents: {
      plan: { model: 'other/model' },
      build: { model: `${model}#high` }
    }
  })
})

it('leaves a legacy build entry alone when an effort is requested without a primary agent', () => {
  const config = { agent: { build: { permission: { edit: 'deny' } } } }
  expect(resolveWithoutPrimaryAgent(config, 'high')).toEqual({ ...config, model: `${model}#high` })
})
