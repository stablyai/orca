import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRemoteAccessDisabledByPolicy } from '../../../shared/remote-runtime/remote-access-policy'
import {
  isDeviceManaged,
  isSignInRequiredByManagedPolicy,
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from './managed-policy-state'

afterEach(() => {
  vi.unstubAllEnvs()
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

describe('disableRemoteAccess', () => {
  const telemetryOnly = {
    status: 'active',
    policy: {
      requireSignIn: false,
      offlineGraceHours: 72,
      disableTelemetry: true,
      source: 'linux-etc'
    }
  } as const

  it('turns remote access off for an active or unreadable policy, and only then', () => {
    expect(isRemoteAccessDisabledByPolicy()).toBe(false)
    setManagedPolicyStateForTests(telemetryOnly)
    expect(isRemoteAccessDisabledByPolicy()).toBe(false)
    setManagedPolicyStateForTests({
      ...telemetryOnly,
      policy: { ...telemetryOnly.policy, disableRemoteAccess: true }
    })
    expect(isRemoteAccessDisabledByPolicy()).toBe(true)
    setManagedPolicyStateForTests({ status: 'invalid', source: 'linux-etc', error: 'corrupt' })
    expect(isRemoteAccessDisabledByPolicy()).toBe(true)
  })

  it('takes the restriction from the desktop that launched a WSL server', () => {
    vi.stubEnv('ORCA_DESKTOP_REMOTE_ACCESS_DISABLED', '1')
    setManagedPolicyStateForTests({ status: 'none' })
    expect(isRemoteAccessDisabledByPolicy()).toBe(true)
    expect(isSignInRequiredByManagedPolicy()).toBe(false)
  })
})
