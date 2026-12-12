import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpChatModel } from './acp-model-menu'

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
