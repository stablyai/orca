import { expect, it } from 'vitest'
import {
  connectorBrowserChoices,
  type ConnectorBrowser,
  type ConnectorPageReturn
} from './connector-page-browser-policy'

type Case = [ConnectorPageReturn, Parameters<typeof connectorBrowserChoices>[1], ConnectorBrowser[]]

it('keeps browser choices within the return path and defaults to the browser that can complete it', () => {
  const cases: Case[] = [
    ['paste', { hostId: 'local' }, ['regular', 'local']],
    ['paste', { hostId: 'ssh:work' }, ['regular', 'local', 'paired']],
    ['cloud', { hostId: 'local' }, ['regular', 'local']],
    ['cloud', { hostId: 'runtime:work' }, ['regular', 'local', 'paired']],
    ['loopback', { hostId: 'local' }, ['regular', 'local']],
    ['loopback', { hostId: 'runtime:work' }, ['paired']],
    ['loopback', { hostId: 'runtime:work', pairedPrefersRegular: true }, ['paired']],
    ['loopback', { hostId: 'runtime:work', pairedFallback: true }, ['paired', 'regular']],
    [
      'loopback',
      { hostId: 'runtime:work', pairedFallback: true, pairedPrefersRegular: true },
      ['regular', 'paired']
    ],
    ['loopback', { hostId: 'ssh:work' }, ['paired']],
    [
      'loopback',
      { hostId: 'ssh:work', pairedFallback: true, pairedPrefersRegular: true },
      ['regular', 'paired']
    ],
    ['loopback', { hostId: 'local', googleBacked: true }, ['regular']],
    ['cloud', { hostId: 'local', googleBacked: true }, ['regular']],
    ['cloud', { hostId: 'runtime:work', googleBacked: true }, ['regular']],
    ['cloud', { hostId: 'ssh:work', googleBacked: true }, ['regular']],
    ['host-session', { hostId: 'runtime:work', pairedFallback: true }, ['paired']]
  ]

  for (const [returnKind, options, expected] of cases) {
    expect(
      connectorBrowserChoices(returnKind, options),
      JSON.stringify([returnKind, options])
    ).toEqual(expected)
  }
})
