import { describe, expect, it } from 'vitest'
import {
  textActionModelDiscoveryHostKey,
  textActionModelDiscoveryPendingKey
} from './text-action-model-discovery-key'

describe('textActionModelDiscoveryHostKey', () => {
  it('keys a global action by the host selected in Settings instead of this computer', () => {
    expect(
      textActionModelDiscoveryHostKey({ remoteEnvironmentId: 'env-linux', catalog: 'this-device' })
    ).toBe('runtime:env-linux')
    expect(textActionModelDiscoveryHostKey({ catalog: 'this-device' })).toBe('local')
  })

  it('keeps a host-owned recipe inside the host local discovery namespace', () => {
    expect(
      textActionModelDiscoveryHostKey({ remoteEnvironmentId: 'env-linux', catalog: 'host' })
    ).toBe('local')
  })

  it('keeps a repository on its own execution host', () => {
    expect(
      textActionModelDiscoveryHostKey({
        repo: { executionHostId: 'runtime:env-linux' },
        remoteEnvironmentId: 'env-other',
        catalog: 'host'
      })
    ).toBe('runtime:env-linux')
  })
})

describe('textActionModelDiscoveryPendingKey', () => {
  it('separates the host settings catalog from this device for the same host and agent', () => {
    const shared = {
      hostKey: 'runtime:env-linux',
      remoteEnvironmentId: 'env-linux',
      pairingRevision: 7,
      agent: 'codex'
    }
    expect(textActionModelDiscoveryPendingKey({ ...shared, catalog: 'host' })).toBe(
      'env-linux@7 codex host'
    )
    expect(textActionModelDiscoveryPendingKey({ ...shared, catalog: 'this-device' })).toBe(
      'env-linux@7 codex this-device'
    )
  })

  it('keeps this computer keyed by its host key', () => {
    expect(
      textActionModelDiscoveryPendingKey({
        hostKey: 'local',
        agent: 'codex',
        catalog: 'this-device'
      })
    ).toBe('local codex this-device')
  })
})
