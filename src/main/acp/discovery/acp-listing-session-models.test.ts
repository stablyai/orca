import { expect, it, onTestFinished, vi } from 'vitest'
import { discoveredModel } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { runAgentModelCatalogSession } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { readSessionModels, type AcpReadSessionModelsResult } from './acp-listing-session-models'

function menu(model: string, effort: string) {
  return [
    {
      id: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: model,
      options: ['initial', 'picked', 'other'].map((value) => ({ value, name: value }))
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      type: 'select',
      category: 'thought_level',
      currentValue: effort,
      options: [{ value: effort, name: effort }]
    }
  ]
}

function hermesListing() {
  const spec = HERMES_LAUNCH_SPEC
  const listing = spec.modelDiscovery
  if (listing.kind !== 'session') {
    throw new Error('Hermes lists models through a session')
  }
  const child = new FakeAcpChild({ command: 'hermes', args: ['acp'], cwd: '/repo', env: {} }, {})
  const { agent } = child
  onTestFinished(async () => {
    vi.useRealTimers()
    if (!child.exited) {
      await child.close()
    }
    agent.close()
  })
  agent.on('initialize', (frame) => agent.reply(frame, { protocolVersion: 1 }))
  agent.on('session/new', (frame) =>
    agent.reply(frame, { sessionId: 'listing', configOptions: menu('initial', 'low') })
  )
  const list = (selected: string[]) =>
    runAgentModelCatalogSession<FakeAcpChild, AcpReadSessionModelsResult>(
      () => child,
      (connection, ready) =>
        readSessionModels(
          spec,
          listing,
          connection,
          '/repo',
          undefined,
          selected,
          undefined,
          ready
        ),
      { label: 'hermes', timeoutMs: null }
    )
  const switches = () =>
    agent.frames.filter((frame) => frame.method === 'session/set_config_option')
  return { child, list, switches }
}

it('probes only the selected Hermes model and keeps the other model discoverable', async () => {
  const { child, list, switches } = hermesListing()
  child.agent.on('session/set_config_option', (frame) =>
    child.agent.reply(frame, { configOptions: menu('picked', 'high') })
  )
  const { models } = await list(['picked'])
  expect(switches()).toMatchObject([{ params: { configId: 'model', value: 'picked' } }])
  expect(models.find((model) => model.id === 'picked')?.efforts).toEqual([
    { value: 'high', label: 'high' }
  ])
  const other = models.find((model) => model.id === 'other')!
  expect(discoveredModel(other, false, 'hermes').effortsKnown).toBe(false)
})

it('retires an unanswered Hermes switch without reusing the session or recording a refusal', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { child, list, switches } = hermesListing()
  const pending = list(['picked', 'other'])
  await tick()
  await vi.runAllTimersAsync()
  expect(child.exited).toBe(true)
  const { models, attemptedModels } = await pending
  expect(attemptedModels).toEqual([])
  expect(models.find((model) => model.id === 'picked')?.effortsKnown).toBe(false)
  expect(switches()).toMatchObject([{ params: { configId: 'model', value: 'picked' } }])
})
