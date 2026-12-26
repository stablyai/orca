import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeTab, makeLayout } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import {
  forgetForegroundTerminalTabs,
  setForegroundTerminalTabIds
} from '@/store/terminals/parking/foreground-terminal-tabs'
import {
  startAgentHibernationCoordinator,
  stopAgentHibernationCoordinator
} from './agent-hibernation-coordinator'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as TerminalWorktreeRoute from '../../workspace/ownership/terminal-worktree-route'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'

const host = vi.hoisted(() => ({ listings: 0 }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeRpcCall>()
  const callRuntimeRpc = async (
    target: RuntimeClientTarget,
    method: RpcMethodName,
    params?: unknown,
    options?: RuntimeRpcCall.RuntimeRpcCallOptions
  ) => {
    if (method !== 'terminal.list') {
      return actual.callRuntimeRpc<unknown>(target, method, params, options)
    }
    host.listings += 1
    throw new Error('runtime_unavailable')
  }
  return { ...actual, callRuntimeRpc }
})
vi.mock('../../workspace/ownership/terminal-worktree-route', async (importOriginal) => ({
  ...(await importOriginal<typeof TerminalWorktreeRoute>()),
  resolveTerminalPtyOwner: (_state: unknown, worktreeId: string) =>
    worktreeId === 'remote-wt'
      ? { kind: 'runtime', environmentId: 'host' }
      : { kind: 'non-runtime' }
}))

const leaf = '11111111-1111-4111-8111-111111111111'
const worktreeOf = (tabId: string): string => (tabId === 'remote' ? 'remote-wt' : 'wt')
const settings = createGlobalSettingsFixture({
  experimentalAgentHibernation: true,
  agentHibernationIdleMs: 120_000
})

function seedPanes(tabIds: string[], visibilityState = 'hidden'): void {
  vi.useFakeTimers()
  const pty = {
    getTerminalAttention: async () => ({}),
    sleepAdmitted: async () => ({ admitted: true }),
    kill: async () => {}
  }
  vi.stubGlobal('window', { api: { pty, ui: {} } })
  vi.stubGlobal('document', { visibilityState })
  const tabsByWorktree: AppState['tabsByWorktree'] = {}
  for (const id of tabIds) {
    const worktreeId = worktreeOf(id)
    tabsByWorktree[worktreeId] = [
      ...(tabsByWorktree[worktreeId] ?? []),
      makeTab({ id, worktreeId, ptyId: id })
    ]
  }
  useAppStore.setState({
    settings,
    tabsByWorktree,
    terminalLayoutsByTabId: Object.fromEntries(
      tabIds.map((id) => [id, { ...makeLayout(), ptyIdsByLeafId: { [leaf]: id } }])
    ),
    ptyIdsByTabId: Object.fromEntries(tabIds.map((id) => [id, [id]]))
  })
}

function report(tabId: string, state: 'working' | 'done'): void {
  const { setAgentStatus } = useAppStore.getState()
  setAgentStatus(
    `${tabId}:${leaf}`,
    { state, prompt: 'hi', agentType: 'claude' },
    undefined,
    { updatedAt: Date.now() },
    { tabId, worktreeId: worktreeOf(tabId) },
    { providerSession: { key: 'session_id', id: `session-${tabId}` } }
  )
}

afterEach(() => {
  stopAgentHibernationCoordinator()
  setForegroundTerminalTabIds([])
  forgetForegroundTerminalTabs(['front'])
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  host.listings = 0
})

it('sleeps only a finished background pane after two hidden confirmations', async () => {
  seedPanes(['finished', 'busy', 'front'])
  setForegroundTerminalTabIds(['front'])
  startAgentHibernationCoordinator()
  report('busy', 'working')
  report('finished', 'done')
  report('front', 'done')

  // First observe the binding, then wait out the idle window for the first confirmation.
  await vi.advanceTimersByTimeAsync(180_000)
  expect(useAppStore.getState().ptyIdsByTabId.finished).toEqual(['finished'])
  await vi.advanceTimersByTimeAsync(60_000)
  const { ptyIdsByTabId, sleepingAgentSessionsByPaneKey } = useAppStore.getState()
  expect(ptyIdsByTabId).toEqual({ finished: [], busy: ['busy'], front: ['front'] })
  expect(sleepingAgentSessionsByPaneKey[`finished:${leaf}`]).toMatchObject({
    origin: 'worktree-sleep',
    providerSession: { id: 'session-finished' }
  })
})

it.each([
  [
    'a workspace window',
    () =>
      vi.stubGlobal('window', {
        ...window,
        api: { ...window.api, ownership: { windowKind: 'workspace' } }
      })
  ],
  ['a paired web client', () => vi.stubGlobal('__ORCA_WEB_CLIENT__', true)]
])('never sleeps a finished pane while %s is hidden', async (_name, stubWindow) => {
  seedPanes(['finished'])
  stubWindow()
  startAgentHibernationCoordinator()
  report('finished', 'done')
  await vi.advanceTimersByTimeAsync(240_000)
  expect(useAppStore.getState().ptyIdsByTabId.finished).toEqual(['finished'])
})

it('keeps a runtime-owned pane awake while hidden without asking its host', async () => {
  seedPanes(['finished', 'remote'])
  startAgentHibernationCoordinator()
  report('finished', 'done')
  report('remote', 'done')

  await vi.advanceTimersByTimeAsync(240_000)
  // The runtime pane's status comes from a session mirror the hidden window has parked.
  expect(useAppStore.getState().ptyIdsByTabId).toEqual({ finished: [], remote: ['remote'] })
  expect(host.listings).toBe(0)
})
