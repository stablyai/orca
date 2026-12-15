import { describe, expect, it } from 'vitest'
import { wslHostAddProgressMessage } from './add-wsl-host-progress-text'

describe('wslHostAddProgressMessage', () => {
  it('names a cold distro boot instead of the generic install hint', () => {
    expect(
      wslHostAddProgressMessage({ distro: 'Ubuntu', stage: 'starting-distro', detail: null })
    ).toBe('Starting Ubuntu…')
  })

  it('leaves later stages to the generic hint', () => {
    expect(
      wslHostAddProgressMessage({ distro: 'Ubuntu', stage: 'installing-server', detail: null })
    ).toBeNull()
  })
})
