import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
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
