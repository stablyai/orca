import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import {
  hostsPairedToServer,
  hostWithInstallation,
  pairedServerKeyOf,
  type PairedServerHostRead
} from './paired-server-host-match'

const server = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported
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
