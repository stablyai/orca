import { describe, expect, it } from 'vitest'
import { hasCodeBuddyAuthOverride, parseCodeBuddyCnSession } from './codebuddy-cn-session'
import { summarizeCodeBuddyCredits } from './codebuddy-cn-fetcher'

describe('CodeBuddy CN personal billing', () => {
  it('accepts only the supported plaintext session and treats auth overrides as a conflict', () => {
    const session = {
      auth: { domain: 'www.codebuddy.cn', accessToken: 'fixture.token' },
      account: { uid: '1234' }
    }
    expect(parseCodeBuddyCnSession(session)).toEqual({ uid: '1234', token: 'fixture.token' })
    expect(
      parseCodeBuddyCnSession({
        ...session,
        auth: { ...session.auth, accessToken: { ciphertext: 'fixture' } }
      })
    ).toBeNull()
    expect(
      parseCodeBuddyCnSession({ ...session, account: { ...session.account, enterpriseId: '56' } })
    ).toBeNull()
    expect(
      parseCodeBuddyCnSession({ ...session, auth: { ...session.auth, domain: 'codebuddy.ai' } })
    ).toBeNull()
    expect(hasCodeBuddyAuthOverride({ CodeBuddy_auth_file_path: 'alternate' })).toBe(true)
  })

  it('adds only current balances, interpreting timezone-less billing dates in China', () => {
    expect(
      summarizeCodeBuddyCredits(
        [
          { Status: 0, CycleCapacityRemainPrecise: '12.75', CycleEndTime: '2026-12-10 20:30:00' },
          { Status: 0, CapacityRemain: 0, ExpiredTime: '2026-12-10 20:00:00' },
          { Status: 3, CapacityRemain: '2.25' },
          { Status: 0, CapacityRemain: '100', DeductionEndTime: '2026-12-10 17:00:00' },
          { Status: 0, CapacityRemain: '100', CycleStartTime: '2026-12-11 00:00:00' }
        ],
        Date.parse('2026-12-10T10:00:00Z')
      )
    ).toEqual({ remaining: 15, expiresAt: Date.parse('2026-12-10T12:30:00Z') })
    expect(
      summarizeCodeBuddyCredits([{ Status: 0, CapacitySize: 500 }], Date.parse('2026-12-10'))
    ).toBeNull()
  })
})
