import { describe, expect, it } from 'vitest'
import {
  mapQwenTokenPlanUsage,
  readQwenTokenPlanGatewayData,
  readQwenTokenPlanSecToken
} from './qwen-token-plan-response'

const envelope = (inner: Record<string, unknown>) => ({ data: { DataV2: { data: inner } } })

describe('readQwenTokenPlanGatewayData', () => {
  it('unwraps a SUCCESS envelope', () => {
    expect(
      readQwenTokenPlanGatewayData(
        envelope({ code: 'SUCCESS', data: { per1MonthPercentage: 0.5 } })
      )
    ).toEqual({ kind: 'ok', data: { per1MonthPercentage: 0.5 } })
  })

  it('treats login, session and token complaints as signed out', () => {
    expect(
      readQwenTokenPlanGatewayData(envelope({ code: 'FAIL', msg: 'Please login first' }))
    ).toEqual({ kind: 'signed-out' })
    expect(readQwenTokenPlanGatewayData({ code: 'ConsoleNeedLogin', message: 'session' })).toEqual({
      kind: 'signed-out'
    })
  })

  it('reports other failures and malformed bodies as a shape problem', () => {
    expect(readQwenTokenPlanGatewayData(envelope({ code: 'BUSY', msg: 'try later' }))).toEqual({
      kind: 'shape'
    })
    expect(readQwenTokenPlanGatewayData(envelope({ code: 'SUCCESS' }))).toEqual({ kind: 'shape' })
    expect(readQwenTokenPlanGatewayData(null)).toEqual({ kind: 'shape' })
    expect(readQwenTokenPlanGatewayData('<html>')).toEqual({ kind: 'shape' })
  })
})

describe('readQwenTokenPlanSecToken', () => {
  it('finds secToken in the user info JSON and rejects bodies without one', () => {
    expect(readQwenTokenPlanSecToken('{"data":{"secToken": "abc123"}}')).toBe('abc123')
    expect(readQwenTokenPlanSecToken('<html>login</html>')).toBeNull()
  })
})

describe('mapQwenTokenPlanUsage', () => {
  it('maps the monthly ratio, reset time, credits and plan', () => {
    const reading = mapQwenTokenPlanUsage(
      {
        per1MonthPercentage: 0.25,
        per1MonthUsedCredits: 250,
        per1MonthTotalCredits: 1000,
        per1MonthResetTime: 1_800_000_000_000
      },
      { specCode: 'solo_plus', remainingDays: 12 }
    )
    expect(reading).toEqual({
      monthly: {
        usedPercent: 25,
        windowMinutes: 43_200,
        resetsAt: 1_800_000_000_000,
        resetDescription: null
      },
      creditUsage: { used: 250, total: 1000 },
      planType: 'solo_plus'
    })
  })

  it('derives the ratio from credits and clamps it when the percentage is missing or over', () => {
    expect(
      mapQwenTokenPlanUsage({ per1MonthUsedCredits: 30, per1MonthTotalCredits: 120 }, null)?.monthly
        .usedPercent
    ).toBe(25)
    expect(mapQwenTokenPlanUsage({ per1MonthPercentage: 1.4 }, null)?.monthly.usedPercent).toBe(100)
  })

  it('returns null without any usable figure and tolerates a missing subscription', () => {
    expect(mapQwenTokenPlanUsage({ per1MonthResetTime: 1 }, null)).toBeNull()
    expect(mapQwenTokenPlanUsage({ per1MonthPercentage: 0.1 }, null)).toMatchObject({
      creditUsage: null,
      planType: null,
      monthly: { resetsAt: null }
    })
  })
})
