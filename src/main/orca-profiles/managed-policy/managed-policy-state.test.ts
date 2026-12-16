import { afterEach, describe, expect, it } from 'vitest'
import {
  isDeviceManaged,
  isSignInRequiredByManagedPolicy,
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from './managed-policy-state'

afterEach(() => {
  resetManagedPolicyStateForTests()
})

describe('isSignInRequiredByManagedPolicy', () => {
  it('stays false for a telemetry-only policy so local profiles keep working', () => {
    setManagedPolicyStateForTests({
      status: 'active',
      policy: {
        requireSignIn: false,
        offlineGraceHours: 72,
        disableTelemetry: true,
        source: 'macos-mdm'
      }
    })
    expect(isDeviceManaged()).toBe(true)
    expect(isSignInRequiredByManagedPolicy()).toBe(false)
  })

  it('is true for a requireSignIn policy', () => {
    setManagedPolicyStateForTests({
      status: 'active',
      policy: { requireSignIn: true, offlineGraceHours: 72, source: 'windows-registry' }
    })
    expect(isSignInRequiredByManagedPolicy()).toBe(true)
  })

  it('fails closed on an invalid policy', () => {
    setManagedPolicyStateForTests({
      status: 'invalid',
      source: 'linux-etc',
      error: 'corrupt json'
    })
    expect(isSignInRequiredByManagedPolicy()).toBe(true)
  })

  it('is false on unmanaged devices', () => {
    expect(isDeviceManaged()).toBe(false)
    expect(isSignInRequiredByManagedPolicy()).toBe(false)
  })
})
