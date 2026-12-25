// #78581: the PC's own window follows the paired window's rule. The host service hears of an explicit
// act from a window's call, abortable or not; a call that only says `wake` reaches it as no more.
import { afterEach, expect, it, vi } from 'vitest'
import type * as Environments from '../../../../shared/remote-runtime/host-catalog/runtime-environments'

const HOST = 'wsl:ubuntu'
const ensureForRuntimeCall = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<void> => {
    throw new Error('host is down')
  })
)
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => ({
    id: HOST,
    name: 'Ubuntu',
    pairingRevision: 1,
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
  })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<typeof Environments>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://127.0.0.1:1' })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind', () => ({
  classifyRuntimeEnvironmentHost: () => ({ kind: 'wsl' })
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({ assertWslHostReachable: () => {} }))
vi.mock('../managed-orcad/runtime-environment-recipe-vm-wake', () => ({
  prepareRecipeVm: async () => ({ wokenPairingRevision: null })
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostPhoneGate: () => null,
  getWslHostService: () => ({ ensureForRuntimeCall })
}))
vi.mock('../../../runtime/client/navigation/desktop-chat-creation-history', () => ({
  desktopChatCreationHistory: () => ({ recordCreate: async () => {} })
}))

const { callFromWindow } = await import('./runtime-environment-window-call')
const { subscribeRuntimeEnvironmentForDocument } =
  await import('../subscriptions/runtime-environment-document-subscription')

afterEach(() => ensureForRuntimeCall.mockClear())

type Tags = { wake?: boolean; personAsked?: boolean }
const call = (tags: Tags) =>
  callFromWindow(() => '/data', undefined, { selector: HOST, method: 'repo.list', ...tags })
const abortableCall = (tags: Tags) =>
  subscribeRuntimeEnvironmentForDocument(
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
    { selector: HOST, method: 'repo.list', ...tags }
  )

it.each([
  ['a call', call],
  ['an abortable call', abortableCall]
])('tells the host service an explicit act from a mere wake: %s', async (_kind, send) => {
  await expect(send({ wake: true })).rejects.toThrow('host is down')
  await expect(send({ wake: true, personAsked: true })).rejects.toThrow('host is down')
  // environment, visibility, wake, background, personAsked
  expect(ensureForRuntimeCall.mock.calls).toEqual([
    [HOST, undefined, true, false, false],
    [HOST, undefined, true, false, true]
  ])
})
