import { expect, it } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { translate } from '../../i18n/mobile-i18n'
import { botLinkPickerOptions } from './bot-link-picker-options'

const studio = (id: string, port: number): HostProfile => ({
  id,
  name: 'Studio Mac',
  endpoint: `ws://127.0.0.1:${port}`,
  deviceToken: 'token',
  publicKeyB64: id,
  lastConnected: 0,
  relay: {
    v: 1,
    directorUrl: 'https://relay.example.com',
    cellUrl: 'https://cell.example.com',
    relayHostId: id,
    assignmentEpoch: 1,
    e2eeFraming: 2
  }
})

// Two equal rows would open the link on a computer the person did not mean.
it('tells apart two computers with one name that only the relay reaches', () => {
  const hosts = [studio('desk', 7001), studio('attic', 7002)]
  const rows = botLinkPickerOptions(
    translate,
    [{ hostId: 'on-desk' }, { hostId: 'on-server' }, { hostId: 'on-attic' }],
    new Map([
      ['on-desk', { pairedHostId: 'desk' }],
      ['on-server', { pairedHostId: 'desk', serverLabel: 'build-box' }],
      ['on-attic', { pairedHostId: 'attic' }]
    ]),
    new Map(hosts.map((host) => [host.id, host]))
  )
  expect(rows).toEqual([
    { value: 'on-desk', label: 'Studio Mac', subtitle: 'Orca Relay · desk' },
    { value: 'on-server', label: 'build-box', subtitle: 'Studio Mac' },
    { value: 'on-attic', label: 'Studio Mac', subtitle: 'Orca Relay · attic' }
  ])
})
