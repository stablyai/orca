import { describe, expect, it } from 'vitest'
import { accessBlock, readMobilePolicy } from './access-events'

describe('managed mobile access', () => {
  it('requires a current matching membership even when a policy specifies only its organizations', () => {
    const policy = readMobilePolicy({ allowedOrgIds: 'org_a, org_b', offlineGraceHours: 1 })
    const member = { orgIds: ['org_b'], verifiedAt: 100 }
    expect(accessBlock(policy, null, 100)).toBe('signin')
    expect(accessBlock(policy, { ...member, orgIds: ['org_other'] }, 100)).toBe('organization')
    expect(accessBlock(policy, member, 100)).toBeNull()
    expect(accessBlock(policy, member, 3_600_100)).toBe('expired')
    expect(accessBlock(policy, member, 99)).toBe('expired')
    expect(accessBlock(policy, { ...member, verifiedAt: Number.NaN }, 100)).toBe('expired')
  })

  it('distinguishes unmanaged devices from corrupt or ambiguous restrictions', () => {
    expect(accessBlock(readMobilePolicy({}), null, 0)).toBeNull()
    for (const raw of [
      null,
      { allowedOrgIds: [] },
      { allowedOrgIds: null },
      { allowedOrgIds: 'company', requireSignIn: false },
      { requireSignIn: false, RequireSignIn: true },
      { requireSignIn: true, offlineGraceHours: 0 }
    ]) {
      expect(accessBlock(readMobilePolicy(raw), null, 0)).toBe('policy')
    }
  })
})
