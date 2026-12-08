import { describe, expect, it } from 'vitest'
import { afterTrustPickerClose, trustPicked } from './trust-picker-steps'

type Sheet = { kind: 'trust' | 'trustOwner'; host: string }

describe('trust picker steps', () => {
  it('keeps the owner confirm open through the close that follows every pick', () => {
    const pick = trustPicked('restricted', 'owner')
    expect(pick).toEqual({ confirm: true, send: null })
    // PickerModal runs onSelect, then onClose, on the same press.
    const opened: Sheet | null = pick.confirm ? { kind: 'trustOwner', host: 'worker-1' } : null
    expect(afterTrustPickerClose(opened)).toEqual({ kind: 'trustOwner', host: 'worker-1' })
  })

  it('sends any other change at once and closes the picker', () => {
    expect(trustPicked('none', 'restricted')).toEqual({ confirm: false, send: 'restricted' })
    expect(trustPicked('owner', 'owner')).toEqual({ confirm: false, send: null })
    const picker: Sheet = { kind: 'trust', host: 'worker-1' }
    expect(afterTrustPickerClose(picker)).toBeNull()
  })
})
