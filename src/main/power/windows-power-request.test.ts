import { describe, expect, it } from 'vitest'
import { holdWindowsAwake } from './windows-power-request'

const SYSTEM = 1
const DISPLAY = 2
const EXECUTION = 4

function requestedTypes(modernStandby: boolean | null, keepScreenOn = false): number {
  let requested = 0
  const release = holdWindowsAwake('test', {
    keepScreenOn,
    loadAddon: () => ({
      POWER_REQUEST_SYSTEM: SYSTEM,
      POWER_REQUEST_DISPLAY: DISPLAY,
      POWER_REQUEST_EXECUTION: EXECUTION,
      isModernStandbyCapable: () => modernStandby,
      acquirePowerRequest: (_reason, types) => {
        requested = types
        return { __brand: 'OrcaPowerRequest' }
      },
      releasePowerRequest: () => {}
    })
  })
  release?.()
  return requested
}

describe('holdWindowsAwake', () => {
  // Display-only let disconnected RDP hosts sleep (#63214); execution-only let Modern Standby laptops sleep (#68750).
  it('always holds a system request and adds the display only where standby follows the screen', () => {
    expect(requestedTypes(false)).toBe(SYSTEM | EXECUTION)
    expect(requestedTypes(true)).toBe(SYSTEM | EXECUTION | DISPLAY)
    expect(requestedTypes(null)).toBe(SYSTEM | EXECUTION | DISPLAY)
    expect(requestedTypes(false, true)).toBe(SYSTEM | EXECUTION | DISPLAY)
  })
})
