import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../shared/rpc-contract/paired-server-asks-params'
import {
  hostsPairedToServer,
  hostWithInstallation,
  outboundServersOfHost,
  pairedServerKeyOf,
  type PairedServerHostRead
} from './paired-server-host-match'

const server = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true,
  extra: Partial<PairedServerListItem> = {}
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported,
  ...extra
})

// Each host pairs to the same server under its own environment id; only the host key is shared.
const reads = new Map<ExecutionHostId, PairedServerHostRead>([
  ['local', { installationId: 'inst-mac', servers: [server('env-mac-s', 'key-s')] }],
  ['runtime:env-wsl', { installationId: 'inst-wsl', servers: [server('env-wsl-s', 'key-s')] }],
  ['runtime:env-box', { installationId: 'inst-box', servers: [server('env-box-t', 'key-t')] }],
  [
    'runtime:env-old',
    { installationId: 'inst-old', servers: [server('env-old-s', 'key-s', false)] }
  ],
  ['runtime:env-s', { installationId: 'inst-s', servers: [server('env-s-mac', 'key-mac')] }]
])

describe('paired server host match', () => {
  it('finds every host paired to the chat server by its host key, never the server itself', () => {
    const serverKey = pairedServerKeyOf(reads.get('local'), 'env-mac-s')
    expect(serverKey).toBe('key-s')
    expect([...hostsPairedToServer(reads, 'key-s', 'runtime:env-s')]).toEqual([
      ['local', 'inst-mac'],
      ['runtime:env-wsl', 'inst-wsl']
    ])
    expect(hostWithInstallation(reads, 'inst-wsl')).toBe('runtime:env-wsl')
  })

  it('knows no key for a server not yet probed or unable to send asks', () => {
    const host: PairedServerHostRead = {
      installationId: 'inst',
      servers: [
        server('env-new', null, null),
        server('env-unprobed', 'key-unprobed', null),
        server('env-old', 'key-old', false)
      ]
    }
    expect(pairedServerKeyOf(host, 'env-new')).toBeNull()
    // Its key is known, but whether its Orca can send asks is not yet.
    expect(pairedServerKeyOf(host, 'env-unprobed')).toBeNull()
    expect(pairedServerKeyOf(host, 'env-old')).toBeNull()
    expect(
      hostsPairedToServer(new Map([['runtime:env-wsl', host]]), 'key-unprobed', 'local')
    ).toEqual(new Map())
  })
})

describe('outboundServersOfHost', () => {
  const HOST_A: ExecutionHostId = 'runtime:mac-a'

  it('matches one-way Server A -> Server B by serverKey and maps Desktop host id to Server A environmentId', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', true)]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-to-b', 'key-b', true)]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-b', 'a-to-b']
    ])
  })

  it('matches when supported is false or null as long as serverKey is non-null, keeping first entry per serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a', true),
        server('mac-unprobed', 'key-unprobed', null),
        server('mac-old', 'key-old', false)
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        server('a-unprobed-first', 'key-unprobed', null),
        server('a-unprobed-second', 'key-unprobed', true),
        server('a-old', 'key-old', false)
      ]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-unprobed', 'a-unprobed-first'],
      ['runtime:mac-old', 'a-old']
    ])
  })

  it('ignores entries with null serverKey, empty environmentId, or sharedAgentName on either side', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a'),
        server('mac-null-key', null),
        server('', 'key-empty-local'),
        server('mac-shared-local', 'key-shared-local', true, { sharedAgentName: 'Ranger' }),
        server('mac-shared-remote', 'key-shared-remote', true),
        server('mac-good', 'key-good', true)
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        server('a-null-key', null),
        server('', 'key-empty-remote'),
        server('a-empty-local', 'key-empty-local'),
        server('a-shared-local', 'key-shared-local', true),
        server('a-shared-remote', 'key-shared-remote', true, { sharedAgentName: 'Scout' }),
        server('a-good', 'key-good', true)
      ]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-good', 'a-good']
    ])
  })

  it('excludes serverHostId itself and any duplicate Desktop pairing sharing its serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a'), server('mac-a-dup', 'key-a'), server('mac-b', 'key-b')]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-self', 'key-a'), server('a-b', 'key-b')]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([['runtime:mac-b', 'a-b']])
  })

  it('excludes servers Desktop is not paired to and returns empty map when local or serverHost is undefined', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a')]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-only', 'key-only-on-a')]
    }
    expect(outboundServersOfHost(local, serverA, HOST_A)).toEqual(new Map())
    expect(outboundServersOfHost(undefined, serverA, HOST_A)).toEqual(new Map())
    expect(outboundServersOfHost(local, undefined, HOST_A)).toEqual(new Map())
  })
})
