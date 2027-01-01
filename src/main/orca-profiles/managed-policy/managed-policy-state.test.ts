import { afterEach, describe, expect, it } from 'vitest'
import {
  isSignInRequiredByManagedPolicy,
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from './managed-policy-state'

afterEach(() => {
  resetManagedPolicyStateForTests()
})

describe('isSignInRequiredByManagedPolicy', () => {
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
})
