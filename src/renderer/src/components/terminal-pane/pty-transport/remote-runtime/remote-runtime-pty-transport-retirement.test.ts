import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  TerminalStreamOpcode
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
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

async function createPane(environmentId = wsl, hydrated = true, tabId = 'tab-1') {
  const { replaceRuntimeEnvironmentRevisions: publish, runtimeEnvironmentLifetime } =
    await import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  publish(hydrated ? [host] : [])
  const transport = createRemoteRuntimePtyTransport(environmentId, {
    worktreeId: 'wt-1',
    tabId,
    leafId: 'pane:1'
  })
  const replaceParent = () => publish([host], { retired: [host.id], sameHost: [] })
  return {
    transport,
    replaceParent,
    publish,
    retirement: runtimeEnvironmentLifetime(host.id).signal
  }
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

it.each([
  ['destroyed', 7],
  ['destroyed then rotated', 8],
  ['destroyed then replaced', null],
  ['replaced', null]
] as const)(
  'cleans up a late create only on the original WSL parent (%s)',
  async (state, closeAt) => {
    const { transport, replaceParent, publish } = await createPane()
    const create = Promise.withResolvers<unknown>()
    const calls: [string, number][] = []
    bridge.runtimeCall.mockImplementation(
      async ({ method, expectedEnvironmentPairingRevision }) => {
        calls.push([method, expectedEnvironmentPairingRevision])
        return method === 'terminal.create' ? create.promise : { ok: true, result: {} }
      }
    )
    const connecting = transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(calls).toEqual([['terminal.create', 7]]))
    if (state !== 'replaced') {
      transport.destroy?.()
    }
    if (state === 'destroyed then rotated') {
      publish([{ ...host, pairingRevision: 8 }], {
        retired: [],
        sameHost: [{ id: host.id, fromRevision: 7, toRevision: 8 }]
      })
    } else if (state !== 'destroyed') {
      replaceParent()
    }
    create.resolve({ ok: true, result: { terminal: { handle: 'old-handle' } } })
    await connecting
    expect(calls).toEqual([
      ['terminal.create', 7],
      ...(closeAt === null ? [] : [['terminal.close', closeAt]])
    ])
    expect(transport.getPtyId()).toBeNull()
    expect(transport.getRecoveryState?.().phase).toBe('disposed')
  }
)

it('never adopts a host retired between hydration and the first connect', async () => {
  const { transport, publish, replaceParent } = await createPane(wsl, false)
  publish([host])
  replaceParent()
  await transport.connect({ url: '', callbacks: {} })
  expect(transport.getRecoveryState?.().phase).toBe('disposed')
  expect(bridge.runtimeCall.mock.calls).toEqual([])
})

async function openPanesOnOlderHost(count: number) {
  const panes = await Promise.all(
    Array.from({ length: count }, (_, index) => createPane(wsl, true, `tab-${index}`))
  )
  const transports = panes.map(({ transport }) => transport)
  onTestFinished(() => transports.forEach((transport) => transport.destroy?.()))
  const { getRemoteRuntimeTerminalMultiplexer } =
    await import('@/runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry')
  const release = getRemoteRuntimeTerminalMultiplexer(wsl).prewarm()
  callbacks?.onResponse({ ok: true, result: { type: 'end', streamId: 1, closedChannel: true } })
  callbacks?.onClose?.()
  release()
  type Channel = { terminals: string[]; closed: boolean; end: () => void }
  const channels: Channel[] = []
  bridge.runtimeSubscribe.mockImplementation(async (_, cb) => {
    const channel: Channel = {
      terminals: [],
      closed: false,
      end: () => {
        cb.onResponse({ ok: true, result: { type: 'end', streamId: 1, closedChannel: true } })
        cb.onClose()
      }
    }
    channels.push(channel)
    cb.onResponse({ ok: true, result: { type: 'ready' } })
    return {
      unsubscribe: () => {
        channel.closed = true
      },
      sendBinary(bytes: Uint8Array<ArrayBufferLike>) {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.opcode === TerminalStreamOpcode.Subscribe) {
          const request = decodeTerminalStreamJson<{ terminal: string }>(frame.payload)!
          channel.terminals.push(request.terminal)
        }
      }
    }
  })
  return { transports, channels }
}

it('gives each concurrent create only its own prewarmed channel on an older host', async () => {
  const { transports, channels } = await openPanesOnOlderHost(3)
  let created = 0
  bridge.runtimeCall.mockImplementation(async ({ method }) =>
    method === 'terminal.create'
      ? { ok: true, result: { terminal: { handle: `terminal-${++created}` } } }
      : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'lost' } }
  )
  await Promise.all(transports.map((pane) => pane.connect({ url: '', callbacks: {} })))
  expect(channels.map(({ terminals }) => terminals)).toEqual([
    ['terminal-1'],
    ['terminal-2'],
    ['terminal-3']
  ])

  channels[0]!.end()
  expect(channels.slice(1, 3).map(({ closed }) => closed)).toEqual([false, false])
  expect(transports.slice(1).map((pane) => pane.getPtyId())).toEqual([
    toRemoteRuntimePtyId('terminal-2', wsl),
    toRemoteRuntimePtyId('terminal-3', wsl)
  ])
})
