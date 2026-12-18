import { expect, it, vi } from 'vitest'
import { subscribeRuntimeEnvironmentForDocument } from './runtime-environment-document-subscription'

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'server') {
      throw new Error('Unknown environment')
    }
    return { id, pairingRevision: 8 }
  }
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../requests/runtime-environment-transport-routing', () => ({
  subscribeRuntimeEnvironment: async () => ({
    requestId: 'stream',
    close() {},
    sendBinary: () => true
  })
}))

it('rejects a relayed terminal from revision 7 before opening its parent at revision 8', async () => {
  const subscription = subscribeRuntimeEnvironmentForDocument(
    {
      getUserDataPath: () => '/data',
      remoteRuntimeSubscriptions: new Map(),
      pendingSubscriptions: new Map(),
      recordLayoutFrame() {}
    },
    {
      hostId: 1,
      isCurrent: () => true,
      isGone: () => false,
      send() {},
      watchRetirement: () => ({ signal: new AbortController().signal, dispose() {} })
    },
    {
      selector: 'relayed-wsl:server:wsl%3AUbuntu',
      method: 'terminal.multiplex',
      expectedEnvironmentPairingRevision: 7
    }
  )
  await expect(subscription).rejects.toThrow(/pairing changed/)
})
