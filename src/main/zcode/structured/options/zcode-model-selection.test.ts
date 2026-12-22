import { expect, it } from 'vitest'
import { ZcodeStructuredOptions } from './zcode-structured-options'

it('retains the provider and switches effort menus when availability follows a sparse snapshot', () => {
  const options = new ZcodeStructuredOptions()
  options.adoptProjectionSettings({
    model: {
      current: { providerId: 'personal-plan', modelId: 'a', options: { reasoningLevel: 'high' } }
    },
    thoughtLevel: { available: [{ value: 'high', label: 'High' }] }
  })
  const first = options.live(null)
  expect(first.current).toMatchObject({ model: 'personal-plan/a', effort: 'high' })
  expect(first.models).toMatchObject([{ id: 'personal-plan/a', efforts: [{ value: 'high' }] }])
  const ref = { providerId: 'other-plan', modelId: 'a' }
  options.adoptAvailability(
    [{ ref, reasoning: { levels: [{ value: 'low' }], defaultLevel: 'low' } }],
    { ref }
  )
  const next = options.live(null)
  expect(next.current).toMatchObject({ model: 'other-plan/a', effort: 'low' })
  expect(next.models).toMatchObject([{ id: 'other-plan/a', efforts: [{ value: 'low' }] }])
})
