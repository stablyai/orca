import { describe, expect, it } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  publicRuntimeEnvironmentWithHostKey,
  runtimeHostKeyFingerprint
} from './runtime-environment-host-key'

function knownEnv(
  id: string,
  publicKeyB64: string,
  overrides: Partial<KnownRuntimeEnvironment> = {}
): KnownRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: `ws-${id}`,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: 'ws://127.0.0.1:6768',
        deviceToken: `token-${id}`,
        publicKeyB64
      }
    ],
    preferredEndpointId: `ws-${id}`,
    ...overrides
  }
}

function sshManagedKnownEnv(
  id: string,
  publicKeyB64: string,
  overrides: Partial<KnownRuntimeEnvironment> = {}
): KnownRuntimeEnvironment {
  return knownEnv(id, publicKeyB64, {
    orcadDeployment: {
      sshTargetId: `ssh-${id}`,
      sshTargetGeneration: 1,
      localPort: 59360,
      remotePort: 6768
    },
    ...overrides
  })
}

describe('publicRuntimeEnvironmentWithHostKey', () => {
  it('marks SSH-managed twins with differing Base64 key spellings while preserving existing hostKeyFingerprint', () => {
    // Same 32-byte key encoded as standard padded Base64 vs unpadded URL-safe Base64.
    const rawKey = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 17 + 250) & 0xff))
    const standardPadded = rawKey.toString('base64')
    const urlSafeUnpadded = standardPadded
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
    expect(standardPadded).not.toBe(urlSafeUnpadded)

    const aliasA = sshManagedKnownEnv('master-a', standardPadded)
    const aliasB = sshManagedKnownEnv('master-b', urlSafeUnpadded)
    const all = [aliasA, aliasB]

    const publicA = publicRuntimeEnvironmentWithHostKey(aliasA, all)
    const publicB = publicRuntimeEnvironmentWithHostKey(aliasB, all)

    // Existing fingerprints keep hashing the saved key spelling so workspace identities stay intact.
    expect(publicA.hostKeyFingerprint).toBe(runtimeHostKeyFingerprint(standardPadded))
    expect(publicB.hostKeyFingerprint).toBe(runtimeHostKeyFingerprint(urlSafeUnpadded))
    expect(publicA.hostKeyFingerprint).not.toBe(publicB.hostKeyFingerprint)

    // Backend twin eligibility still recognizes both aliases via canonical key matching.
    expect(publicA.hasManagedSshTwin).toBe(true)
    expect(publicB.hasManagedSshTwin).toBe(true)
  })

  it('marks solo SSH-managed entries and manual-only duplicates as having no managed SSH twin', () => {
    const key = Buffer.alloc(32, 9).toString('base64')
    const managed = sshManagedKnownEnv('master', key)
    const manual = knownEnv('manual-copy', key)
    const all = [managed, manual]

    expect(publicRuntimeEnvironmentWithHostKey(managed, [managed]).hasManagedSshTwin).toBe(false)
    expect(publicRuntimeEnvironmentWithHostKey(managed, all).hasManagedSshTwin).toBe(false)
    expect(publicRuntimeEnvironmentWithHostKey(manual, all).hasManagedSshTwin).toBe(false)
  })

  it('matches managed SSH twins on secondary non-preferred endpoints', () => {
    const primaryKeyA = Buffer.alloc(32, 1).toString('base64')
    const primaryKeyB = Buffer.alloc(32, 2).toString('base64')
    const sharedSecondaryKey = Buffer.alloc(32, 3).toString('base64')

    const aliasA = sshManagedKnownEnv('alias-a', primaryKeyA, {
      endpoints: [
        {
          id: 'ws-a-1',
          kind: 'websocket',
          label: 'WebSocket',
          endpoint: 'ws://127.0.0.1:6768',
          deviceToken: 'tok-a-1',
          publicKeyB64: primaryKeyA
        },
        {
          id: 'ws-a-2',
          kind: 'websocket',
          label: 'Secondary',
          endpoint: 'ws://127.0.0.1:6769',
          deviceToken: 'tok-a-2',
          publicKeyB64: sharedSecondaryKey
        }
      ],
      preferredEndpointId: 'ws-a-1'
    })
    const aliasB = sshManagedKnownEnv('alias-b', primaryKeyB, {
      endpoints: [
        {
          id: 'ws-b-1',
          kind: 'websocket',
          label: 'WebSocket',
          endpoint: 'ws://127.0.0.1:6770',
          deviceToken: 'tok-b-1',
          publicKeyB64: primaryKeyB
        },
        {
          id: 'ws-b-2',
          kind: 'websocket',
          label: 'Secondary',
          endpoint: 'ws://127.0.0.1:6771',
          deviceToken: 'tok-b-2',
          publicKeyB64: sharedSecondaryKey.replace(/=+$/, '')
        }
      ],
      preferredEndpointId: 'ws-b-1'
    })

    const publicA = publicRuntimeEnvironmentWithHostKey(aliasA, [aliasA, aliasB])
    const publicB = publicRuntimeEnvironmentWithHostKey(aliasB, [aliasA, aliasB])
    expect(publicA.hasManagedSshTwin).toBe(true)
    expect(publicB.hasManagedSshTwin).toBe(true)
  })
})
