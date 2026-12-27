import { describe, expect, it } from 'vitest'
import {
  mapCodebuddyEnterpriseReading,
  mapCodebuddyPersonalReading,
  parseCodebuddyEnvelope,
  parseCodebuddyEnterpriseUsage,
  parseCodebuddyPersonalSummary
} from './codebuddy-usage-mapping'

// All fixture values are REDACTED; only field names and numeric shapes are real.
const PERSONAL_SUMMARY_DATA = {
  Packages: [
    {
      PackageCode: 'REDACTED',
      CycleTotalCapacity: '1300',
      CycleRemainCapacity: '779.21000055',
      CycleUsedCapacity: '520.79',
      CycleFrozenCapacity: '0',
      CapacityUnit: 'credits',
      TotalCount: 13
    },
    {
      PackageCode: 'REDACTED',
      CycleTotalCapacity: '500',
      CycleRemainCapacity: '500',
      CycleUsedCapacity: '0',
      CycleFrozenCapacity: '0',
      CapacityUnit: 'credits',
      TotalCount: 1
    }
  ],
  TotalCredits: '1279.210000550000000000000000000000000004',
  SubscriptionPackageCode: '',
  SubscriptionPackageName: 'REDACTED',
  IsPaidUser: false,
  IsProtectedPriceUser: false,
  CreditGroups: []
}

describe('parseCodebuddyEnvelope', () => {
  it('splits a zero-code envelope from its data', () => {
    const envelope = parseCodebuddyEnvelope({
      code: 0,
      msg: 'OK',
      requestId: 'REDACTED',
      data: { a: 1 }
    })
    expect(envelope).toEqual({ kind: 'ok', data: { a: 1 } })
  })

  it('reports business rejections with the backend message', () => {
    const envelope = parseCodebuddyEnvelope({ code: 10001, msg: 'uid or enterpriseID is empty' })
    expect(envelope).toEqual({
      kind: 'rejected',
      code: 10001,
      message: 'uid or enterpriseID is empty'
    })
  })

  it('falls back to a code label when the rejection has no message', () => {
    expect(parseCodebuddyEnvelope({ code: 500 })).toEqual({
      kind: 'rejected',
      code: 500,
      message: 'code 500'
    })
  })

  it('marks non-object payloads and missing data as unparseable or rejected', () => {
    expect(parseCodebuddyEnvelope('not json')).toEqual({ kind: 'unparseable' })
    expect(parseCodebuddyEnvelope({ code: 0 })).toEqual({
      kind: 'rejected',
      code: 0,
      message: 'CodeBuddy did not return usage data'
    })
  })

  it('rejects a numeric-string business code instead of publishing its data', () => {
    expect(
      parseCodebuddyEnvelope({ code: '5001', msg: 'quota exceeded', data: { TotalCredits: 0 } })
    ).toEqual({ kind: 'rejected', code: 5001, message: 'quota exceeded' })
  })

  it('keeps a numeric-string zero code working', () => {
    expect(parseCodebuddyEnvelope({ code: '0', data: { a: 1 } })).toEqual({
      kind: 'ok',
      data: { a: 1 }
    })
  })

  it('leaves a non-numeric code unjudged rather than inventing a rejection', () => {
    expect(parseCodebuddyEnvelope({ code: 'OK', data: { a: 1 } })).toEqual({
      kind: 'ok',
      data: { a: 1 }
    })
  })
})

describe('parseCodebuddyPersonalSummary', () => {
  it('prefers the backend TotalCredits rollup over the package sum', () => {
    const credits = parseCodebuddyPersonalSummary(PERSONAL_SUMMARY_DATA)
    expect(credits?.remaining).toBe(1279.21)
    expect(credits?.total).toBe(1800)
    expect(credits?.used).toBe(520.79)
  })

  it('falls back to the package sum when TotalCredits is missing', () => {
    const { TotalCredits: _ignored, ...withoutRollup } = PERSONAL_SUMMARY_DATA
    expect(parseCodebuddyPersonalSummary(withoutRollup)?.remaining).toBe(1279.21)
  })

  it('marks empty summaries as lacking credit data so the enterprise meter is probed', () => {
    const credits = parseCodebuddyPersonalSummary({
      Packages: [],
      TotalCredits: '0',
      IsPaidUser: false
    })
    expect(credits?.hasCreditData).toBe(false)
    expect(credits?.remaining).toBe(0)
  })

  it('rejects missing package balances without losing explicit zero credits', () => {
    expect(parseCodebuddyPersonalSummary({ Packages: [null] })).toBeNull()
    expect(parseCodebuddyPersonalSummary({ Packages: [{ CycleRemainCapacity: null }] })).toBeNull()
    expect(
      parseCodebuddyPersonalSummary({ Packages: [{ CycleRemainCapacity: '0' }] })
    ).toMatchObject({
      remaining: 0,
      hasCreditData: true
    })
    expect(parseCodebuddyPersonalSummary({ TotalCredits: 0 })).toMatchObject({
      remaining: 0,
      hasCreditData: true
    })
  })
})

describe('parseCodebuddyEnterpriseUsage', () => {
  it('computes remaining as limit minus used credit', () => {
    const credits = parseCodebuddyEnterpriseUsage({
      credit: '410.5',
      limitNum: '1000',
      cycleStartTime: 'REDACTED',
      cycleEndTime: '2026-12-31 23:59:59',
      cycleResetTime: 'REDACTED'
    })
    expect(credits).not.toBeNull()
    expect(credits).toMatchObject({ total: 1000, used: 410.5, remaining: 589.5, unlimited: false })
    expect(credits?.resetsAt).toBe(Date.parse('2026-12-31T23:59:59'))
  })

  it('marks negative limits as unlimited with no remaining figure', () => {
    const credits = parseCodebuddyEnterpriseUsage({ credit: '410.5', limitNum: '-1' })
    expect(credits).toMatchObject({ total: 0, remaining: 0, unlimited: true })
  })

  it('accepts the newer limit_num and used_num field names', () => {
    expect(parseCodebuddyEnterpriseUsage({ used_num: '10', limit_num: '40' })).toMatchObject({
      total: 40,
      used: 10,
      remaining: 30
    })
  })

  it('drops an unreadable cycle end instead of inventing a reset time', () => {
    expect(
      parseCodebuddyEnterpriseUsage({ credit: '0', limitNum: '5', cycleEndTime: 'nope' })?.resetsAt
    ).toBeNull()
  })

  it('returns null when the envelope names no enterprise field at all', () => {
    expect(parseCodebuddyEnterpriseUsage({ cycleEndTime: '2026-12-31 23:59:59' })).toBeNull()
  })
})

describe('reading mappers', () => {
  it('maps a personal summary to a credits-only ok reading', () => {
    const credits = parseCodebuddyPersonalSummary(PERSONAL_SUMMARY_DATA)
    if (!credits) {
      throw new Error('Expected personal credits')
    }
    const reading = mapCodebuddyPersonalReading(credits, {
      authProvenance: 'host'
    })
    expect(reading.provider).toBe('codebuddy')
    expect(reading.status).toBe('ok')
    expect(reading.session).toBeNull()
    expect(reading.weekly).toBeNull()
    expect(reading.extraUsage).toEqual({
      unit: 'credits',
      balance: 1279.21,
      unlimited: false,
      enabled: true,
      disabledReason: null,
      resetsAt: null
    })
  })

  it('maps an enterprise reading with its cycle end as the reset', () => {
    const credits = parseCodebuddyEnterpriseUsage({
      credit: '10',
      limitNum: '100',
      cycleEndTime: '2026-12-31 23:59:59'
    })
    expect(credits).not.toBeNull()
    const reading = mapCodebuddyEnterpriseReading(credits!)
    expect(reading.extraUsage).toMatchObject({ balance: 90, unlimited: false })
    expect(
      reading.extraUsage && reading.extraUsage.unit === 'credits' && reading.extraUsage.resetsAt
    ).toBe(Date.parse('2026-12-31T23:59:59'))
  })
})
