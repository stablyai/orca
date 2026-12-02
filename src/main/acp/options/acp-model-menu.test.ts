import { describe, expect, it } from 'vitest'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'
import { acpChatModel, acpModelMenuModels } from './acp-model-menu'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

const MODEL = 'p/m'
const HASHED = 'custom/model#2'
const flat: SelectOption = {
  id: 'model',
  name: 'Model',
  type: 'select',
  currentValue: MODEL,
  options: [MODEL, HASHED].map((value) => ({ value, name: value }))
}
const grouped: SelectOption = {
  ...flat,
  options: [{ group: 'custom', name: 'Custom', options: [{ value: HASHED, name: HASHED }] }]
}
const splits = { chatModelSplitsVariant: true } as const

describe('acpChatModel', () => {
  it.each([
    ['splits a #variant', splits, 'p/m#v', flat, 'p/m/v'],
    ['splits without a model option', splits, 'p/m#v', null, 'p/m/v'],
    ['keeps a listed # id whole', splits, HASHED, flat, HASHED],
    ['keeps a grouped listed # id whole', splits, HASHED, grouped, HASHED],
    ['keeps a leading #', splits, '#v', flat, '#v'],
    ['leaves other dialects unchanged', {}, 'p/m#v', flat, 'p/m#v'],
    [
      'maps through chatModelIds first',
      { ...splits, chatModelIds: new Map([['cli', 'p/m#v']]) },
      'cli',
      flat,
      'p/m/v'
    ]
  ])('%s', (_name, dialect, value, option, expected) => {
    expect(acpChatModel(dialect, value, option)).toBe(expected)
  })
})

describe('acpModelMenuModels', () => {
  const state: SessionModelState = {
    availableModels: [
      { modelId: 'p/m', name: 'M', _meta: { contextWindow: 400000 } },
      { modelId: 'p/n', name: 'N' },
      { modelId: 'p/u', name: 'U' }
    ],
    currentModelId: 'p/m'
  }
  const models = (modelWindows?: ReadonlyMap<string, number>) =>
    acpModelMenuModels({
      dialect: {},
      modelOption: null,
      effortOption: null,
      state,
      currentModel: 'p/m',
      ...(modelWindows ? { modelWindows } : {})
    })

  it('shows the window the agent states for the picked model', () => {
    expect(models().find((model) => model.id === 'p/m')?.contextWindowTokens).toBe(400000)
  })

  it('falls back to the account catalog for a model the agent states no window for', () => {
    const catalog = new Map([['p/n', 200000]])
    expect(models(catalog).find((model) => model.id === 'p/n')?.contextWindowTokens).toBe(200000)
  })

  it('keeps the agent stated window ahead of the catalog', () => {
    const catalog = new Map([['p/m', 100000]])
    expect(models(catalog).find((model) => model.id === 'p/m')?.contextWindowTokens).toBe(400000)
  })

  it('states no window for a model neither source names', () => {
    const catalog = new Map([['p/n', 200000]])
    expect(models(catalog).find((model) => model.id === 'p/u')?.contextWindowTokens).toBeUndefined()
  })
})
