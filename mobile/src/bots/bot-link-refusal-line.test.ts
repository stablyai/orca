import { describe, expect, it } from 'vitest'
import type { Translate } from '../i18n/mobile-i18n'
import { accessRequestRefusalLine } from './bot-link-copy'

const keyOf: Translate = (key) => key
const english: Translate = (_key, fallback) => fallback

describe('accessRequestRefusalLine', () => {
  it('takes each refusal from its own key, as the desktop does', () => {
    expect(
      (['not-owner', 'expired', 'failed', 'unsupported'] as const).map((kind) =>
        accessRequestRefusalLine({ kind }, keyOf)
      )
    ).toEqual([
      'bots.accessRequest.notOwner',
      'bots.accessRequest.expired',
      'bots.accessRequest.failed',
      'bots.accessRequest.unsupportedFromPhone'
    ])
  })

  it('keeps the shared English', () => {
    expect(accessRequestRefusalLine({ kind: 'failed' }, english)).toBe(
      'Couldn’t open this request. Check your connection, then try again.'
    )
  })
})
