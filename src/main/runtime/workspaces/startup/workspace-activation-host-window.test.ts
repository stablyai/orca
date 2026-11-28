// hostWindow says only what the host window's send returned, and whether a window exists at all.
import { afterEach, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { WORKTREE_METHODS } from '../../rpc/methods/workspaces/worktree'

const REPO = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: 'blue', addedAt: 1 }
const WORKTREE_ID = 'repo::/scan'
const WINDOW_ID = 7

function runtimeWith(sent: boolean | undefined | 'no-notifier', windowOpen: boolean) {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => windowOpen && id === WINDOW_ID,
    hasLiveRenderer: () => windowOpen,
    sendToWindow: () => windowOpen,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [REPO],
      getRepo: (id) => (id === REPO.id ? REPO : undefined)
    })
  )
  Object.assign(runtime, {
    resolveGitWorktreeSelector: async () => ({ id: WORKTREE_ID, repoId: REPO.id }),
    wakeWorkspaceVm: async () => null,
    getExistingOrchestrationDb: () => null
  })
  runtime.attachWindow(WINDOW_ID)
  runtime.markGraphReady(WINDOW_ID)
  const activateWorktree = vi.fn(() => (sent === 'no-notifier' ? undefined : sent))
  if (sent !== 'no-notifier') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activation reaches only activateWorktree on this notifier.
    runtime.setNotifier({ activateWorktree } as unknown as RuntimeNotifier)
  }
  return { runtime, activateWorktree }
}

afterEach(() => {
  setRuntimeDesktopSurface(null)
})

it.each([
  // [send result, window open, hostWindow]
  [true, true, 'requested'],
  [false, true, 'unavailable'],
  [false, false, 'none'],
  // A notifier that reports nothing is not evidence of a send.
  [undefined, true, 'unavailable'],
  [undefined, false, 'none'],
  ['no-notifier', false, 'none'],
  // A window with no notifier bound to it could not be asked.
  ['no-notifier', true, 'unavailable']
] as const)('send %s with window open %s reports %s', async (sent, windowOpen, hostWindow) => {
  const { runtime, activateWorktree } = runtimeWith(sent, windowOpen)
  const result = await runtime.activateManagedWorktree(`id:${WORKTREE_ID}`, { navigation: 'host' })
  expect(result.hostWindow).toBe(hostWindow)
  if (sent !== 'no-notifier') {
    expect(activateWorktree).toHaveBeenCalledWith(
      REPO.id,
      WORKTREE_ID,
      undefined,
      undefined,
      undefined
    )
  }
})

function withoutHostNavigation(runtime: OrcaRuntimeService) {
  const notifyClientsActivateWorktree = vi.fn()
  Object.assign(runtime, {
    notifyClientsActivateWorktree,
    hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => undefined,
    refreshMobileSessionPtyRecords: async () => undefined,
    notifyMobileSessionTabsChanged: () => undefined
  })
  return notifyClientsActivateWorktree
}

it.each([
  // [navigation, asks the host window, tells paired clients]
  ['caller', false, false],
  ['clients', false, true],
  ['all', true, true]
] as const)(
  'navigation %s asks the host window: %s, clients: %s',
  async (navigation, host, clients) => {
    const { runtime, activateWorktree } = runtimeWith(true, true)
    const notifyClients = withoutHostNavigation(runtime)
    const result = await runtime.activateManagedWorktree(`id:${WORKTREE_ID}`, { navigation })
    if (host) {
      expect(result.hostWindow).toBe('requested')
      expect(activateWorktree).toHaveBeenCalledTimes(1)
    } else {
      expect(result).not.toHaveProperty('hostWindow')
      expect(activateWorktree).not.toHaveBeenCalled()
    }
    expect(notifyClients).toHaveBeenCalledTimes(clients ? 1 : 0)
  }
)

it('never asks the host window for a paired caller that names no navigation', async () => {
  const { runtime, activateWorktree } = runtimeWith(true, true)
  const notifyClients = withoutHostNavigation(runtime)
  const response = await new RpcDispatcher({ runtime, methods: WORKTREE_METHODS }).dispatch(
    {
      id: 'activate',
      authToken: 'paired',
      method: 'worktree.activate',
      params: { worktree: `id:${WORKTREE_ID}` }
    },
    { clientKind: 'runtime', pairedDeviceId: 'device_a' }
  )
  expect(response.ok ? response.result : response.error).not.toHaveProperty('hostWindow')
  expect(response.ok).toBe(true)
  expect(activateWorktree).not.toHaveBeenCalled()
  expect(notifyClients).not.toHaveBeenCalled()
})
