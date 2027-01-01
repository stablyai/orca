import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  installFakeServerPaneHost
} from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn(), setState: vi.fn() } }))

let callbacks: MultiplexSubscriptionCallbacks = null
let paneHandle = 'terminal-1'
const mocks = createRemoteRuntimeTransportMocks({
  getCallbacks: () => callbacks,
  setCallbacks: (next) => (callbacks = next),
  getResolvedPaneHandle: () => paneHandle,
  setResolvedPaneHandle: (handle) => (paneHandle = handle)
})

beforeEach(() => mocks.resetRemoteRuntimeTransport())

const answer = (...capabilities: string[]): RuntimeEnvironmentStatus => ({
  status: {
    runtimeId: 'r',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 1,
    liveLeafCount: 1,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    capabilities: ['runtime.status.compat.v1', ...capabilities]
  },
  checkedAt: 1
})
const V1_4_199 = answer()
const V1_4_200 = answer('agent-session.background-task-stop.v1')

/** A shell must never run keys typed under the card that says its server is refused. */
it.each([
  ['known before the pane opens', 'before'],
  ['known only once it is attached', 'after'],
  ['known again after the status was forgotten', 'again'],
  ['and its terminal is restarted meanwhile', 'restart']
])('keeps a too old server away from a pane until it is updated: %s', async (_case, known) => {
  const { registerHostStatusSource } = await import('@/runtime/rpc/compatibility/too-old-servers')
  let status: RuntimeEnvironmentStatus | undefined
  let changed = (_change: { ids: ReadonlySet<string> }): void => {}
  registerHostStatusSource({
    read: () => status,
    subscribeChanges: (listener) => (changed = listener)
  })
  const serverAnswers = (next: RuntimeEnvironmentStatus | undefined): void => {
    status = next
    changed({ ids: new Set(['env-1']) })
  }
  const server = installFakeServerPaneHost(mocks, () => callbacks)
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const pane = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true
  })
  onTestFinished(() => pane.destroy?.())
  const open = (): void =>
    pane.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'), callbacks: {} })

  if (known === 'before') {
    serverAnswers(V1_4_199)
    open()
  } else {
    if (known === 'again') {
      serverAnswers(V1_4_199)
      serverAnswers(undefined)
    }
    open()
    await vi.waitFor(() => expect(pane.isConnected()).toBe(true))
    serverAnswers(V1_4_199)
  }
  await vi.waitFor(() => expect(pane.getRecoveryState?.().phase).toBe('disconnected'))
  if (known === 'restart') {
    server.host.handle = 'terminal-2'
    const listed = await mocks.runtimeCall({ method: 'session.tabs.list' })
    const { queueAcceptedWebSessionTerminalSnapshot } =
      await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
    queueAcceptedWebSessionTerminalSnapshot(listed.result, 'env-1')
    await vi.waitFor(() =>
      expect(pane.getPtyId()).toBe(toRemoteRuntimePtyId('terminal-2', 'env-1'))
    )
  }
  const calls = mocks.runtimeCall.mock.calls.length
  expect(pane.sendInput('rm -rf .\r', 'driving')).toBe(false)
  pane.retryRecovery?.(true)
  await vi.waitFor(() => expect(pane.getRecoveryState?.().phase).toBe('disconnected'))
  pane.sendInput('rm -rf .\r', 'driving')
  expect(mocks.runtimeCall.mock.calls.length).toBe(calls)

  serverAnswers(V1_4_200)
  await vi.waitFor(() => expect(pane.isConnected()).toBe(true))
  pane.sendInput('ls\r', 'driving')
  await vi.waitFor(() => expect(server.received(server.host.handle)).toBe('ls\r'))
})
