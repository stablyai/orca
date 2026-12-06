import { describe, expect, it } from 'vitest'
import { getOnceFlags } from './automation-once-flag'
import { encodeHeardToken, HEARD_TOKEN_ERROR } from '../../shared/automation-wait-heard'

function onceBy(by: string): ReturnType<typeof getOnceFlags> {
  return getOnceFlags(
    new Map<string, string | boolean>([
      ['once', true],
      ['by', by]
    ])
  )
}

describe('getOnceFlags --by', () => {
  it('refuses a day its month does not have instead of rolling it into the next month', () => {
    for (const by of [
      '2101-02-29T09:00:00+09:00',
      '2101-02-30T09:00:00+09:00',
      '2100-02-29T09:00:00Z',
      '2101-04-31 09:00'
    ]) {
      expect(() => onceBy(by)).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    }
    expect(onceBy('2104-02-29T09:00:00+09:00')).toEqual({ by: Date.UTC(2104, 1, 29) })
  })
})

describe('getOnceFlags --heard', () => {
  const entry = `ci_finished stablyai/orca#54160 ci-finished:777:${'a'.repeat(40)}:1 passed`
  function onceHeard(heard: string, once = true): ReturnType<typeof getOnceFlags> {
    return getOnceFlags(
      new Map<string, string | boolean>([
        ...(once ? [['once', true] as const] : []),
        ['heard', heard]
      ])
    )
  }

  it('keeps the entries of a token a run printed', () => {
    expect(onceHeard(encodeHeardToken([entry]))).toEqual({ heard: [entry] })
    expect(getOnceFlags(new Map([['once', true]]))).toEqual({})
  })

  it('takes the longest entries a run can print', () => {
    const longest = `ci_finished ${'o/r#1'.padEnd(200, '9')} ${'k'.repeat(300)} `
    const heard = Array.from({ length: 8 }, (_, n) => `${longest}${'x'.repeat(9 + n)}`)
    expect(onceHeard(encodeHeardToken(heard))).toEqual({ heard })
  })

  it('refuses a token a run did not print, in one line', () => {
    for (const token of [
      '',
      'not a token!',
      encodeHeardToken([]),
      encodeHeardToken(['review stablyai/orca#1 review-1 ']),
      encodeHeardToken(['ci_finished has spaces in it x passed']),
      encodeHeardToken(['ci_finished o/r#1 "key" passed']),
      encodeHeardToken(['ci_finished o/r#1 key ']),
      encodeHeardToken(['pr_conflicted o/r#1 key passed']),
      encodeHeardToken(Array.from({ length: 9 }, (_, n) => entry.replace(':1 ', `:${n + 1} `))),
      Buffer.from('{"heard":1}').toString('base64url')
    ]) {
      expect(() => onceHeard(token)).toThrow(HEARD_TOKEN_ERROR)
    }
    expect(() => onceHeard(encodeHeardToken([entry]), false)).toThrow('--heard needs --once')
  })
})
