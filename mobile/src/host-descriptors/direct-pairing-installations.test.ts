import { afterEach, describe, expect, it } from 'vitest'
import {
  directPairingInstallationIds,
  forgetHostInstallation,
  recordHostInstallation,
  setHostPairingRefused
} from './direct-pairing-installations'

afterEach(() => {
  forgetHostInstallation('mini')
})

describe('direct pairing installations', () => {
  it('names a directly paired server until the host forgets or refuses the pairing', () => {
    expect(directPairingInstallationIds(null)).toEqual([])
    recordHostInstallation('mini', 'install-mini')
    recordHostInstallation('mini', 'install-mini')
    expect(directPairingInstallationIds(null)).toEqual(['install-mini'])
    setHostPairingRefused('mini', true)
    expect(directPairingInstallationIds(null)).toEqual([])
    setHostPairingRefused('mini', false)
    expect(directPairingInstallationIds(null)).toEqual(['install-mini'])
    forgetHostInstallation('mini')
    expect(directPairingInstallationIds(null)).toEqual([])
  })
})
