// E9: the bridge reads a host's projects only through the stream follower's admission gate, both
// for the hosts it starts with and for each host the store later lists.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type SubscriberOptions = { requestProjectRefresh: (environmentId: string) => void }
const mocks = vi.hoisted(() => {
  const subscriberOptions: SubscriberOptions[] = []
  return { request: vi.fn(), afterAdmission: vi.fn(), subscriberOptions }
})

vi.mock('../../../lib/work-items/linear/linear-linked-issue-refresh', () => ({
  registerLinearLinkedIssueRefresh: () => ({ handle: vi.fn() }),
  refreshDefaultLinkedLinearIssue: vi.fn()
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh', () => ({
  refreshRuntimeEnvironmentCatalog: vi.fn(),
  setRuntimeEnvironmentCatalogSource: vi.fn()
}))
vi.mock('./runtime-client-events-sync', () => ({
  createRuntimeClientEventsSync: () => ({ sync: vi.fn(), stop: vi.fn() })
}))
vi.mock('../workspace-catalog/runtime-project-catalog-refresh', () => ({
  createRuntimeProjectCatalogRefreshScheduler: () => ({ request: mocks.request, stop: vi.fn() })
}))
vi.mock('../../../store/slices/worktrees/metadata/worktree-lineage-readiness', () => ({
  invalidateRemoteWorktreeLineage: vi.fn()
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map(),
  subscribeAppStoreWithStatuses: () => () => {}
}))
vi.mock('./runtime-environment-subscription-selection', () => ({
  buildRuntimeClientEventEnvironmentKey: (ids: string[]) => ids.join(','),
  createRuntimeEnvironmentStoreSyncSubscriber: (options: SubscriberOptions) => {
    mocks.subscriberOptions.push(options)
    return vi.fn()
  },
  getReachableRuntimeEnvironmentIds: () => [],
  getRuntimeClientEventEnvironmentIds: () => ['relayed-wsl:win:Ubuntu'],
  invalidateRuntimeClientEventReplay: vi.fn(),
  pickRuntimeEnvironmentSyncState: () => ({}),
  runtimeEnvironmentSyncWrites: (handle: unknown) => handle
}))
vi.mock('./relayed-wsl-host-client-events', () => ({
  catchUpHostAfterGap: vi.fn(),
  createRelayedStreamFollower: () =>
    Object.assign(vi.fn(), { afterAdmission: mocks.afterAdmission }),
  refreshStreamHostStatus: vi.fn(),
  syncStreamsOnRelayedWslHostLists: () => () => {},
  withRelayedStreamErrorRelist: vi.fn()
}))

import { registerRuntimeClientIpcBridge } from './runtime-client-ipc-bridge'

beforeEach(() => {
  vi.stubGlobal('window', { api: { runtimeEnvironments: {} } })
  mocks.request.mockClear()
  mocks.afterAdmission.mockClear()
  mocks.subscriberOptions.length = 0
})
afterEach(() => vi.unstubAllGlobals())

const register = (): void => {
  registerRuntimeClientIpcBridge([], {
    worktreeChangeRefreshQueue: { dispose: vi.fn(), enqueue: vi.fn() },
    activateNotifiedWorktree: vi.fn(async () => null)
  })
}

it('holds the project refresh of a host it starts with until that host is admitted', () => {
  register()
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.afterAdmission).toHaveBeenCalledWith('relayed-wsl:win:Ubuntu', expect.any(Function))
  mocks.afterAdmission.mock.calls[0][1]()
  expect(mocks.request).toHaveBeenCalledWith('relayed-wsl:win:Ubuntu')
})

it('holds the project refresh of a newly listed host until that host is admitted', () => {
  register()
  mocks.afterAdmission.mockClear()
  mocks.subscriberOptions[0].requestProjectRefresh('relayed-wsl:win:Debian')
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.afterAdmission).toHaveBeenCalledWith('relayed-wsl:win:Debian', expect.any(Function))
  mocks.afterAdmission.mock.calls[0][1]()
  expect(mocks.request).toHaveBeenCalledWith('relayed-wsl:win:Debian')
})
