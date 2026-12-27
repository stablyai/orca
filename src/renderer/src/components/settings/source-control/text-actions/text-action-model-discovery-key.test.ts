import { describe, expect, it } from 'vitest'
import {
  textActionModelDiscoveryHostKey,
  textActionModelDiscoveryPendingKey
} from './text-action-model-discovery-key'

describe('textActionModelDiscoveryHostKey', () => {
  it('keys a global action by the host selected in Settings instead of this computer', () => {
    expect(textActionModelDiscoveryHostKey({ remoteEnvironmentId: 'env-linux' })).toBe(
      'runtime:env-linux'
    )
    expect(textActionModelDiscoveryHostKey({})).toBe('local')
  })

  it('keeps a repository on its own execution host', () => {
    expect(
      textActionModelDiscoveryHostKey({
        repo: { executionHostId: 'runtime:env-linux' },
        remoteEnvironmentId: 'env-other'
      })
    ).toBe('runtime:env-linux')
  })
})

describe('textActionModelDiscoveryPendingKey', () => {
  it('separates the host settings catalog from this device for the same host and agent', () => {
    const shared = {
      hostKey: 'runtime:env-linux',
      remoteEnvironmentId: 'env-linux',
      pairingRevision: 'rev-1',
      agent: 'codex'
    }
    expect(textActionModelDiscoveryPendingKey({ ...shared, catalog: 'host' })).not.toBe(
      textActionModelDiscoveryPendingKey({ ...shared, catalog: 'this-device' })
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
