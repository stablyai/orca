import { describe, expect, it } from 'vitest'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { hydratePet } from './pet-hydration'

describe('hydratePet', () => {
  it.each(['auto', 'on', 'off'] as const)('preserves valid persisted petBobMode %s', (mode) => {
    const ui: PersistedUIState = { ...getDefaultUIState(), petBobMode: mode }
    expect(hydratePet(ui).petBobMode).toBe(mode)
  })

  it('defaults missing petBobMode to auto', () => {
    const ui: PersistedUIState = getDefaultUIState()
    delete ui.petBobMode
    expect(hydratePet(ui).petBobMode).toBe('auto')
  })

  it.each(['', 'always', null, true, 123, {}])(
    'defaults invalid persisted petBobMode %o to auto',
    (invalidMode) => {
      const ui: PersistedUIState = getDefaultUIState()
      Reflect.set(ui, 'petBobMode', invalidMode)
      expect(hydratePet(ui).petBobMode).toBe('auto')
    }
  )
})
