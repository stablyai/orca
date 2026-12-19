// A browser profile listing that fails after its host was removed must not write an empty list
// back under that host: the removal purge already dropped it, and nothing would drop it again.
import { describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async () => {
    throw new Error('host gone')
  })
}))

const MACHINE = 'qa-win'
const RELAYED_HOST = toRuntimeExecutionHostId(
  toRelayedWslHostEnvironmentId({ pairedEnvironmentId: MACHINE, hostEnvironmentId: 'wsl:ubuntu' })
)

describe('a failed browser profile listing', () => {
  it.each([toRuntimeExecutionHostId(MACHINE), RELAYED_HOST])(
    'writes nothing for %s once its machine is removed',
    async (hostId) => {
      const store = createTestStore()
      seedStore(store, { removedRuntimeEnvironmentIds: new Set([MACHINE]) })
      await store.getState().fetchBrowserSessionProfiles(hostId)
      expect(Object.hasOwn(store.getState().browserSessionProfilesByHostId, hostId)).toBe(false)
    }
  )

  it('still records an empty list for a host that is not removed', async () => {
    const hostId = toRuntimeExecutionHostId('other-mac')
    const store = createTestStore()
    seedStore(store, { removedRuntimeEnvironmentIds: new Set([MACHINE]) })
    await store.getState().fetchBrowserSessionProfiles(hostId)
    expect(store.getState().browserSessionProfilesByHostId[hostId]).toEqual([])
  })
})
