// The bridge hands a paired machine's relayHostsChanged to the relayed host catalog, so the
// window re-reads that machine's WSL host list instead of keeping the one it read at launch.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AppState } from '@/store/types'

type OnEvent = (environmentId: string, event: RuntimeClientEvent) => void
const mocks = vi.hoisted(() => ({
  onEvent: new Array<OnEvent>(),
  refreshFresh: vi.fn(async () => [])
}))

vi.mock('../../../lib/work-items/linear/linear-linked-issue-refresh', () => ({
  registerLinearLinkedIssueRefresh: () => ({ handle: vi.fn() }),
  refreshDefaultLinkedLinearIssue: vi.fn()
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh', () => ({
  refreshRuntimeEnvironmentCatalog: vi.fn(),
  setRuntimeEnvironmentCatalogSource: vi.fn()
}))
vi.mock('./runtime-client-events-sync', () => ({
  createRuntimeClientEventsSync: (options: { onEvent: OnEvent }) => {
    mocks.onEvent.push(options.onEvent)
    return { sync: vi.fn(), stop: vi.fn() }
  }
}))
vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: mocks.refreshFresh,
  relistRelayedWslHostAfterRefusal: vi.fn()
}))

import { useAppStore } from '../../../store/index'
import { registerRuntimeClientIpcBridge } from './runtime-client-ipc-bridge'

beforeEach(() => {
  vi.stubGlobal('window', { api: { runtimeEnvironments: {} } })
  mocks.onEvent.length = 0
  mocks.refreshFresh.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

it('re-reads the relayed host list when a paired machine says it changed', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only id, source and deployment.
  const machine = { id: 'win', name: 'Desk PC' } as AppState['runtimeEnvironments'][number]
  useAppStore.setState({ runtimeEnvironments: [machine] })
  const unsubs: (() => void)[] = []
  const stop = registerRuntimeClientIpcBridge(unsubs, {
    worktreeChangeRefreshQueue: { dispose: vi.fn(), enqueue: vi.fn() },
    activateNotifiedWorktree: vi.fn(async () => null)
  })
  mocks.onEvent[0]!('win', { type: 'relayHostsChanged' })
  expect(mocks.refreshFresh).toHaveBeenCalledTimes(1)
  stop()
  unsubs.forEach((unsub) => unsub())
})
