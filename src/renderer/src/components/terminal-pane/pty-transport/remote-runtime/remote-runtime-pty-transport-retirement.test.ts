import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ tabsByWorktree: {} }) } }))

const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
let callbacks: MultiplexSubscriptionCallbacks = null
const bridge = createRemoteRuntimeTransportMocks({
  getCallbacks: () => callbacks,
  setCallbacks: (next) => {
    callbacks = next
  },
  getResolvedPaneHandle: () => 'terminal-1',
  setResolvedPaneHandle: () => {}
})

beforeEach(bridge.resetRemoteRuntimeTransport)
afterEach(() => vi.unstubAllGlobals())

async function createPane() {
  const { replaceRuntimeEnvironmentRevisions: publish } =
    await import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  publish([host])
  const transport = createRemoteRuntimePtyTransport(wsl, {
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    leafId: 'pane:1'
  })
  const replaceParent = () => publish([host], { retired: [host.id], sameHost: [] })
  return { transport, replaceParent }
}

it('retires the handle and all one-shot writes when a WSL parent reuses its revision', async () => {
  const { transport, replaceParent } = await createPane()
  onTestFinished(() => transport.destroy?.())
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  bridge.runtimeCall.mockClear()

  replaceParent()
  const sent = transport.sendInputImmediate('private')
  const resized = transport.resize(100, 30, { claim: true })
  const accepted = await transport.sendInputAccepted?.('private', 'driving')
  expect(bridge.runtimeCall.mock.calls).toEqual([])
  expect([sent, resized, accepted]).toEqual([false, false, false])
  expect(transport.getPtyId()).toBeNull()
})

it.each(['destroyed then replaced', 'replaced', 'destroyed'])(
  'cleans up a late create only on the original WSL parent (%s)',
  async (state) => {
    const { transport, replaceParent } = await createPane()
    const create = Promise.withResolvers<unknown>()
    const methods: string[] = []
    bridge.runtimeCall.mockImplementation(async ({ method }: { method: string }) => {
      methods.push(method)
      return method === 'terminal.create' ? create.promise : { ok: true, result: {} }
    })
    const connecting = transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(methods).toEqual(['terminal.create']))
    if (state !== 'replaced') {
      transport.destroy?.()
    }
    if (state !== 'destroyed') {
      replaceParent()
    }
    create.resolve({ ok: true, result: { terminal: { handle: 'old-handle' } } })
    await connecting
    expect(methods).toEqual(
      state === 'destroyed' ? ['terminal.create', 'terminal.close'] : ['terminal.create']
    )
    expect(transport.getPtyId()).toBeNull()
    expect(transport.getRecoveryState?.().phase).toBe('disposed')
  }
)
