import { describe, expect, it } from 'vitest'
import { DSH_ACP_DIALECT } from '../acp-dialects/dsh-dialect'
import {
  NewSessionResponseSchema,
  type SessionConfigOption
} from '../generated/acp-protocol.generated'
import { buildAcpOptionsMenu } from './acp-model-menu'
import { acpSelectByCategory } from './acp-select-choices'

const selectOption = (
  id: string,
  category?: string
): Extract<SessionConfigOption, { type: 'select' }> => ({
  id,
  name: id,
  ...(category ? { category } : {}),
  type: 'select',
  currentValue: 'm1',
  options: [{ value: 'm1', name: 'M1' }]
})

const boolOption = (
  id: string,
  category?: string
): Extract<SessionConfigOption, { type: 'boolean' }> => ({
  id,
  name: id,
  ...(category ? { category } : {}),
  type: 'boolean',
  currentValue: false
})

describe('acpSelectByCategory', () => {
  it('skips non-select options that share the target category or model id', () => {
    const model = selectOption('model', 'model')
    expect(acpSelectByCategory([boolOption('fast', 'model'), model], 'model')).toBe(model)

    const idOnly = selectOption('model')
    expect(acpSelectByCategory([boolOption('model'), idOnly], 'model')).toBe(idOnly)
  })
})

it('keeps ACP model groups without changing model ids and groups flat DSH tuples by provider', () => {
  const menu = (options: unknown, dialect = DSH_ACP_DIALECT) => {
    const response = NewSessionResponseSchema.parse({
      sessionId: 'session',
      configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'm1', options }]
    })
    return buildAcpOptionsMenu(dialect, response.configOptions ?? [], null, undefined).models
  }

  const tuple = '["dsh-route","m1"]'
  expect(
    menu([
      { group: 'native-id', name: 'Native label', options: [{ value: tuple, name: 'Model' }] },
      { group: 'second-id', name: 'Second label', options: [{ value: 'm1', name: 'Model' }] }
    ])
  ).toMatchObject([
    { id: tuple, label: 'Model (Native label)', group: { id: 'native-id', label: 'Native label' } },
    { id: 'm1', label: 'Model (Second label)', group: { id: 'second-id', label: 'Second label' } }
  ])

  const flat = [{ value: tuple, name: 'Model' }]
  expect(menu(flat)).toMatchObject([
    { id: tuple, label: 'Model', group: { id: 'dsh-route', label: 'dsh-route' } }
  ])
  expect(menu(flat, {})[0]).not.toHaveProperty('group')
})
