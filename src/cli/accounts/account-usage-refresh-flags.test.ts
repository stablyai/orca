import { describe, expect, it } from 'vitest'
import { parseAccountListUsageRefreshFlags } from './account-usage-refresh-flags'

describe('parseAccountListUsageRefreshFlags', () => {
  it('parses muse provider refresh with optional explicit probe authorization', () => {
    expect(parseAccountListUsageRefreshFlags(new Map())).toEqual({})
    expect(parseAccountListUsageRefreshFlags(new Map([['refresh-provider', 'muse']]))).toEqual({
      refreshProvider: 'muse'
    })
    expect(
      parseAccountListUsageRefreshFlags(
        new Map<string, string | boolean>([
          ['refresh-provider', 'muse'],
          ['allow-muse-probe', true]
        ])
      )
    ).toEqual({ refreshProvider: 'muse', allowMuseQuotaProbe: true })
  })

  it('rejects --allow-muse-probe without --refresh-provider muse or with unsupported providers', () => {
    expect(() => parseAccountListUsageRefreshFlags(new Map([['allow-muse-probe', true]]))).toThrow(
      '--allow-muse-probe requires `--refresh-provider muse`.'
    )
    expect(() =>
      parseAccountListUsageRefreshFlags(
        new Map<string, string | boolean>([
          ['refresh-provider', 'claude'],
          ['allow-muse-probe', true]
        ])
      )
    ).toThrow('--allow-muse-probe can only be used with `--refresh-provider muse`.')
    expect(() =>
      parseAccountListUsageRefreshFlags(new Map([['refresh-provider', 'unknown-provider']]))
    ).toThrow('Unsupported --refresh-provider "unknown-provider".')
  })

  it('rejects refresh flags when listing one agent', () => {
    expect(() =>
      parseAccountListUsageRefreshFlags(
        new Map([
          ['agent', 'claude'],
          ['refresh-provider', 'claude']
        ])
      )
    ).toThrow('cannot be combined with --agent')
    expect(() =>
      parseAccountListUsageRefreshFlags(
        new Map([
          ['agent', 'claude'],
          ['allow-muse-probe', true]
        ])
      )
    ).toThrow('cannot be combined with --agent')
  })
})
