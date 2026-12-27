import { expect, it } from 'vitest'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { applyAcpSessionOption } from '../acp/options/acp-session-option-write'
import { applyAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import type { ModelInfo, SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import type { AcpStructuredSession } from '../acp/session/acp-structured-session-contract'
import { MINIMAX_CODE_LAUNCH_SPEC } from './minimax-code-acp-launch-spec'

// `mcode acp` 0.8.4: a model that always thinks is one entry, one that can think or not is a pair.
const M4 = 'minimax/MiniMax-M4'
const FLASH = 'minimax/MiniMax-M3.1-Flash'
const M3 = 'minimax/MiniMax-M3'
const LEVELS = ['default', 'low', 'medium', 'high', 'xhigh', 'max']

function listed(modelId: string, name: string, thinking: Record<string, unknown>): ModelInfo {
  const [providerId, model, variant] = modelId.split(/[/#]/)
  return {
    modelId,
    name,
    _meta: { 'minimax-code/model': { providerId, modelId: model, variant, thinking } }
  }
}

const ALWAYS_THINKS = { mode: 'forced_on', defaultEffort: 'default', effortOptions: LEVELS }
const CAN_THINK = { mode: 'switchable', effortOptions: [] }
const AVAILABLE = [
  listed(M4, 'M4', ALWAYS_THINKS),
  listed(FLASH, 'M3.1-Flash', ALWAYS_THINKS),
  listed(`${M3}#none-thinking`, 'M3', CAN_THINK),
  listed(`${M3}#thinking`, 'M3 · thinking', CAN_THINK)
]

function start(
  current: string,
  origin: 'new' | 'loaded',
  available: readonly ModelInfo[] = AVAILABLE
) {
  const writes: { configId: string; value: string }[] = []
  let running = current
  let effort = current.includes('#') ? undefined : 'default'
  // mcode offers `thinkingEffort` only while a model with effort options runs.
  const configOptions = (): SessionConfigOption[] => {
    const model: SessionConfigOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: running,
      options: available.map(({ modelId, name }) => ({ value: modelId, name }))
    }
    if (!effort) {
      return [model]
    }
    const thinking: SessionConfigOption = {
      id: 'thinkingEffort',
      name: 'Thinking effort',
      category: 'thought_level',
      type: 'select',
      currentValue: effort,
      options: LEVELS.map((level) => ({ value: level, name: level }))
    }
    return [model, thinking]
  }
  const spec = MINIMAX_CODE_LAUNCH_SPEC
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession(
    {
      models: { currentModelId: current, availableModels: [...available] },
      configOptions: configOptions()
    },
    origin
  )
  const session = {
    spec,
    options,
    connection: {
      setConfigOption: async (configId: string, value: string) => {
        writes.push({ configId, value })
        if (configId === 'model') {
          running = value
          effort = value.includes('#') ? undefined : 'default'
        } else {
          effort = value
        }
        return { configOptions: configOptions() }
      },
      setModel: async () => ({})
    }
  }
  const run = (requested: { model?: string; effort?: string }) =>
    applyAcpMessageOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyAcpMessageOptions reads only spec and options here.
      session as unknown as AcpStructuredSession,
      requested,
      (key, value) =>
        applyAcpSessionOption(session, { key, value }, { agent: 'minimax-code', timeoutMs: 5_000 }),
      () => true
    )
  return { options, run, writes }
}

it('lists a thinking pair as one model, and each model with the efforts its metadata advertises', () => {
  const { options } = start(`${M3}#none-thinking`, 'new')
  expect(
    options
      .read()
      .models.map((model) => [model.id, model.label, model.efforts.map(({ value }) => value)])
  ).toEqual([
    [M4, 'MiniMax M4', LEVELS],
    [FLASH, 'MiniMax M3.1 Flash', LEVELS],
    [M3, 'MiniMax M3', ['off', 'on']]
  ])
  expect(options.read().current).toMatchObject({ model: M3, effort: 'off' })
  expect(options.refusesEffort('high')).toBe(true)

  const flash = start(FLASH, 'new').options
  expect(flash.read().current).toMatchObject({ model: FLASH, effort: 'default' })
  expect(flash.read().models[0]).toMatchObject({ defaultEffort: 'default' })
})

it('writes a thinking switch as the variant it names, and a send after a pick writes nothing', async () => {
  const { options, run, writes } = start(`${M3}#none-thinking`, 'new')

  await run({ model: M3, effort: 'on' })
  expect(writes).toEqual([{ configId: 'model', value: `${M3}#thinking` }])
  expect(options.read().current).toMatchObject({ model: M3, effort: 'on' })

  writes.length = 0
  await run({ model: M3, effort: 'on' })
  expect(writes).toEqual([])

  // A model that always thinks takes its effort on its own option.
  await run({ model: M4, effort: 'high' })
  expect(writes).toEqual([
    { configId: 'model', value: M4 },
    { configId: 'thinkingEffort', value: 'high' }
  ])

  const reopened = start(`${M3}#none-thinking`, 'loaded')
  await reopened.run({ model: M3, effort: 'off' })
  expect(reopened.writes).toEqual([])
})

it('keeps a variant beside a thinking pair as its own row, and writes its id as it is', async () => {
  // mcode lists every variant of a model; only the thinking pair is one switch.
  const FOO = 'custom_provider:gateway/foo'
  const { options, run, writes } = start(`${FOO}#slow`, 'new', [
    listed(`${FOO}#none-thinking`, 'Foo', CAN_THINK),
    listed(`${FOO}#thinking`, 'Foo · thinking', CAN_THINK),
    listed(`${FOO}#slow`, 'Foo · slow', {})
  ])
  expect(
    options
      .read()
      .models.map((model) => [model.id, model.label, model.efforts.map(({ value }) => value)])
  ).toEqual([
    [FOO, 'Foo', ['off', 'on']],
    [`${FOO}#slow`, 'Foo · slow', []]
  ])
  expect(options.read().current).toMatchObject({ model: `${FOO}#slow` })

  // Picking the switch from `#slow` names a thinking variant; it does not keep `#slow`.
  await run({ model: FOO, effort: 'on' })
  expect(writes).toEqual([{ configId: 'model', value: `${FOO}#thinking` }])

  writes.length = 0
  await run({ model: `${FOO}#slow` })
  expect(writes).toEqual([{ configId: 'model', value: `${FOO}#slow` }])
})

it('keeps the variant suffix of a row beside a shipped model thinking pair', () => {
  // A shipped model's catalog name would otherwise label the switch and its other variant alike.
  const GATEWAY_M3 = 'custom_provider:gateway/MiniMax-M3'
  const { options } = start(`${GATEWAY_M3}#slow`, 'new', [
    listed(`${GATEWAY_M3}#none-thinking`, 'MiniMax-M3', CAN_THINK),
    listed(`${GATEWAY_M3}#thinking`, 'MiniMax-M3 · thinking', CAN_THINK),
    listed(`${GATEWAY_M3}#slow`, 'MiniMax-M3 · slow', {})
  ])
  expect(options.read().models.map((model) => [model.id, model.label])).toEqual([
    [GATEWAY_M3, 'MiniMax M3'],
    [`${GATEWAY_M3}#slow`, 'MiniMax M3 · slow']
  ])
})

it('starts another family switch on its default instead of keeping the running one', async () => {
  const FOO = 'custom_provider:gateway/foo'
  const BAR = 'custom_provider:gateway/bar'
  const { options, run, writes } = start(`${FOO}#none-thinking`, 'new', [
    listed(`${FOO}#none-thinking`, 'Foo', CAN_THINK),
    listed(`${FOO}#thinking`, 'Foo · thinking', CAN_THINK),
    listed(`${BAR}#none-thinking`, 'Bar', CAN_THINK),
    listed(`${BAR}#thinking`, 'Bar · thinking', CAN_THINK)
  ])
  // Picking the row the chat is on keeps its running variant.
  await run({ model: FOO })
  expect(writes).toEqual([])

  await run({ model: BAR })
  expect(writes).toEqual([{ configId: 'model', value: `${BAR}#thinking` }])
  expect(options.read().current).toMatchObject({ model: BAR, effort: 'on' })
})

it('names the running variant as the concrete model, an id the session lists', () => {
  const off = start(`${M3}#none-thinking`, 'new').options
  expect(off.concreteModelId()).toBe(`${M3}#none-thinking`)
  expect(off.runningModelId(`${M3}#none-thinking`)).toBe(`${M3}#none-thinking`)
  // The bare family the picker shows still names the running variant.
  expect(off.runningModelId(M3)).toBe(`${M3}#none-thinking`)

  expect(start(`${M3}#thinking`, 'new').options.concreteModelId()).toBe(`${M3}#thinking`)
  // A model that always thinks is its own concrete id.
  expect(start(FLASH, 'new').options.concreteModelId()).toBe(FLASH)
})
