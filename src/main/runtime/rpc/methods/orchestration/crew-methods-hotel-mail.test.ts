import { describe, expect, it } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { hotelMailTrafficAccess, ORCHESTRATION_CREW_METHODS } from './crew-methods'

function allowed(ctx: Parameters<typeof hotelMailTrafficAccess>[0]['ctx']): boolean {
  try {
    hotelMailTrafficAccess({ ctx })
    return true
  } catch {
    return false
  }
}

describe('orchestration.mailTrafficSubscribe access', () => {
  it('is local-only and lets only a person’s Orca window watch all mail', () => {
    const method = ORCHESTRATION_CREW_METHODS.find(
      (candidate) => candidate.name === 'orchestration.mailTrafficSubscribe'
    )
    expect(method?.orchestrationAccess).toMatchObject({
      kind: 'localOnly',
      rule: hotelMailTrafficAccess
    })
    expect(allowed({ caller: { kind: 'desktop' } })).toBe(true)
    // A paired Orca window says it is one; an undeclared paired client keeps its scoped reads.
    const paired = { kind: 'paired-device', deviceId: 'd' } as const
    expect(
      allowed({
        caller: paired,
        clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
      })
    ).toBe(true)
    expect(allowed({ caller: paired })).toBe(false)
    expect(allowed({})).toBe(false)
  })
})
