import { expect, it } from 'vitest'
import { peerBoundPageRoute } from './peer-bound-page-route'

it.each([
  ['runtime:wsl:Ubuntu', 'runtime:wsl%3AUbuntu', true],
  ['runtime:wsl%3AUbuntu', 'runtime:wsl:Ubuntu', true],
  [undefined, undefined, true],
  ['', undefined, true],
  ['invalid', undefined, false],
  [' ', undefined, false],
  [undefined, 'invalid', false],
  ['runtime:other', 'runtime:seed', false]
] as const)(
  'binds only equivalent valid execution hosts: native=%s page=%s',
  (native, page, matches) => {
    const route = peerBoundPageRoute(
      {
        pathname: '/h/seed/session/workspace',
        params: page === undefined ? {} : { executionHost: page }
      },
      'seed',
      { hostId: 'seed', executionHost: native, expectedPeerFingerprint: 'recorded-peer' }
    )
    expect(route.params?.expectedPeerFingerprint).toBe(matches ? 'recorded-peer' : undefined)
  }
)
