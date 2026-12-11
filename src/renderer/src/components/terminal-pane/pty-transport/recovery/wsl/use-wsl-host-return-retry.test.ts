import { describe, expect, it } from 'vitest'
import { wslHostReturnStep } from './use-wsl-host-return-retry'

describe('wslHostReturnStep', () => {
  it('revives panes when a host waiting on the user Connect first reaches Ready', () => {
    let armed = wslHostReturnStep(null, 'wsl-1', undefined, true).armedFor
    expect(armed).toBe('wsl-1')
    // Connect moves the host off idle, so the wait ends before Ready arrives.
    armed = wslHostReturnStep(armed, 'wsl-1', 'connecting', false).armedFor
    expect(wslHostReturnStep(armed, 'wsl-1', 'ready', false)).toEqual({
      armedFor: null,
      returned: true
    })
  })

  it('still revives after a stop, and never for a host that was never refused', () => {
    const armed = wslHostReturnStep(null, 'wsl-1', 'distro-stopped', false).armedFor
    expect(wslHostReturnStep(armed, 'wsl-1', 'ready', false).returned).toBe(true)
    expect(wslHostReturnStep(null, 'wsl-1', 'ready', false).returned).toBe(false)
    expect(wslHostReturnStep('wsl-2', 'wsl-1', 'ready', false).returned).toBe(false)
  })
})
