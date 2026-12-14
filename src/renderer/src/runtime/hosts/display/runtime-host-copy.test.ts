// A WSL host its paired machine stopped idle reads "Asleep" wherever host health is labelled; only a
// VM is "Suspended".
import { expect, it } from 'vitest'
import { getExecutionHostHealthLabel } from './runtime-host-copy'

it('names an asleep WSL host asleep, and a suspended VM suspended', () => {
  expect(getExecutionHostHealthLabel('suspended')).toBe('Asleep')
  expect(getExecutionHostHealthLabel('suspended', undefined, undefined, 'suspended')).toBe(
    'Suspended'
  )
})
