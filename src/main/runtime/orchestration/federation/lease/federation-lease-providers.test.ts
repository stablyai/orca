import { describe, expect, it } from 'vitest'
import { FederationLeaseProviders } from './federation-lease-providers'

describe('evidence scope', () => {
  it('asks evidence only for scoped hosts or names the owner allowed, whatever else is scoped', () => {
    const providers = new FederationLeaseProviders(/^pod-[0-9]+$/)
    expect(providers.evidenceAllowed('env-laptop', 'laptop')).toBe(false)
    expect(providers.evidenceAllowed('env-pod', 'pod-1')).toBe(true)

    providers.registerEvidenceScope(() => new Set(['env-pool']))
    expect(providers.evidenceAllowed('env-pool', 'member')).toBe(true)
    expect(providers.evidenceAllowed('env-pod', 'pod-1')).toBe(true)
    expect(providers.evidenceAllowed('env-laptop', 'laptop')).toBe(false)
    expect(new FederationLeaseProviders(null).evidenceAllowed('env-pod', 'pod-1')).toBe(false)
  })
})
