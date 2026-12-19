// A pane whose host terminal has a handle but no process (a slept pane, say) is refused with
// "no_connected_pty". It parks after the second refusal and checks again only on new evidence.
// Perf contract for #64452: before it, such a pane resubscribed on a backoff for the whole recovery
// window and on every host publish. Counts the Subscribe frames and RPCs the pane sends to the host.
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from './recovery/remote-runtime-pty-recovery-limits'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  encodeTerminalStreamFrame,
  encodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { PtyTransport, PtyTransportRecoveryState } from '../pty-transport-types'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let callbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'
const { runtimeCall, subscriptionSendBinary, emitSnapshot, resetRemoteRuntimeTransport } =
  createRemoteRuntimeTransportMocks({
    getCallbacks: () => callbacks,
    setCallbacks: (next) => {
      callbacks = next
    },
    getResolvedPaneHandle: () => resolvedPaneHandle,
    setResolvedPaneHandle: (handle) => {
      resolvedPaneHandle = handle
    }
  })

// The host owning the one web pane under test. Mocked data only.
const newHost = (surface: 'ready' | 'pending' = 'ready') => ({
  pty: true,
  surface,
  handle: 'terminal-1',
  incarnationId: 'inc-1',
  userActivationWakes: false,
  /** Refusal frames arrive before the pane's subscribe call settles. */
  refusesAtOnce: false,
  /** Fails the input RPC the pane sent while it was still healthy. */
  failSend: (_message: string): void => {}
})
let host = newHost()
let activations: string[]
// Why loaded per test: the harness resets modules, and the pane listens on its own copy of the feed.
let queueSnapshot: (snapshot: RuntimeMobileSessionTabsResult, environmentId: string) => void
let version = 0

function snapshot(): RuntimeMobileSessionTabsResult {
  const tab = {
    type: 'terminal' as const,
    id: 'host-tab-1::pane:1',
    parentTabId: 'host-tab-1',
    leafId: 'pane:1',
    title: 'Terminal',
    isActive: true
  }
  return {
    worktree: 'wt-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: ++version,
    activeGroupId: null,
    activeTabId: tab.id,
    activeTabType: 'terminal',
    tabs: [
      host.surface === 'ready'
        ? { ...tab, status: 'ready', terminal: host.handle, incarnationId: host.incarnationId }
        : { ...tab, status: 'pending-handle', terminal: null }
    ]
  }
}

function installHost(): void {
  host = newHost()
  activations = []
  const respond = (result: unknown): void => callbacks?.onResponse({ ok: true, result })
  runtimeCall.mockImplementation(
    async (request: { method: string; params?: { intent?: string } }) => {
      if (request.method === 'session.tabs.activate') {
        activations.push(request.params?.intent ?? 'none')
        host.pty ||= host.userActivationWakes && request.params?.intent === 'user'
        // An activation makes the host publish its worktree while the pane's lookup is still in flight.
        queueSnapshot(snapshot(), 'env-1')
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'session.tabs.list') {
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'terminal.send') {
        await new Promise((_, reject) => {
          host.failSend = (message) => reject(new Error(message))
        })
      }
      return { ok: true, result: {} }
    }
  )
  subscriptionSendBinary.mockImplementation((bytes: Uint8Array<ArrayBufferLike>) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode !== TerminalStreamOpcode.Subscribe) {
      return
    }
    const { streamId, terminal } = decodeTerminalStreamJson<{
      streamId: number
      terminal: string
    }>(frame.payload)!
    if (host.pty && host.surface === 'ready' && terminal === host.handle) {
      queueMicrotask(() => {
        respond({ type: 'subscribed', streamId, capabilities: {} })
        emitSnapshot(streamId, 'prompt$ ')
      })
      return
    }
    // The host waits for a PTY, then refuses as it really does: binary Error, JSON error, JSON end.
    const refuse = (): void => {
      callbacks?.onBinary?.(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.Error,
          streamId,
          seq: 0,
          payload: encodeTerminalStreamText('no_connected_pty')
        })
      )
      respond({ type: 'error', streamId, message: 'no_connected_pty' })
      respond({ type: 'end', streamId })
    }
    if (host.refusesAtOnce) {
      queueMicrotask(refuse)
    } else {
      setTimeout(refuse, 10)
    }
  })
}

function subscribes(): string[] {
  return subscriptionSendBinary.mock.calls.flatMap(([bytes]) => {
    const frame = decodeTerminalStreamFrame(bytes)
    return frame?.opcode === TerminalStreamOpcode.Subscribe
      ? [decodeTerminalStreamJson<{ terminal: string }>(frame.payload)!.terminal]
      : []
  })
}

/** Every RPC and Subscribe sent to the host so far: the work a parked pane must not do. */
const workSent = (): number => runtimeCall.mock.calls.length + subscribes().length

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 10; i += 1) {
    await vi.advanceTimersByTimeAsync(0)
  }
}

/** The host publishes its worktree, as every sibling title or status change does. */
async function publish(times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    queueSnapshot(snapshot(), 'env-1')
    await settle()
  }
}

type Pane = { transport: PtyTransport; states: PtyTransportRecoveryState[] }
const state = (pane: Pane): PtyTransportRecoveryState => pane.transport.getRecoveryState!()
const PARKED = { phase: 'recovering', waiting: true, waitReason: 'no-pty' }

/** Opens the pane on terminal-1, then drops the link while the host's terminal has no PTY. */
async function openParkedPane(): Promise<Pane> {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  queueSnapshot = (
    await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
  ).queueAcceptedWebSessionTerminalSnapshot
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1'
  })
  const states: PtyTransportRecoveryState[] = []
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: { onRecoveryStateChange: (next) => states.push(next) }
  })
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true), { timeout: 10_000 })
  onTestFinished(() => transport.destroy?.())
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const pane = { transport, states }
  void transport.sendInputAccepted?.('x', 'driving')
  await settle()
  host.pty = false
  callbacks?.onClose?.()
  await settle(1_000)
  expect(state(pane)).toMatchObject(PARKED)
  return pane
}

describe('a remote pane whose host terminal has no PTY', () => {
  // Why: a cold transport import can outlast one test's timeout on a busy machine.
  beforeAll(async () => {
    await import('./remote-runtime-pty-transport')
  }, 120_000)

  beforeEach(() => {
    resetRemoteRuntimeTransport()
    installHost()
  })

  it('parks on the second refusal and stays silent until the host shows a new process', async () => {
    const pane = await openParkedPane()
    expect(subscribes()).toHaveLength(3)
    expect(pane.states.filter((seen) => seen.waiting && !seen.waitReason)).toEqual([])

    const work = workSent()
    await settle(60_000)
    await publish(20)
    expect(workSent()).toBe(work)
    expect(state(pane)).toMatchObject(PARKED)

    await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    expect(state(pane)).toMatchObject({ phase: 'disconnected', waitReason: 'no-pty' })
    await publish(10)
    expect(workSent()).toBe(work)

    host.pty = true
    host.incarnationId = 'inc-2'
    await publish(3)
    expect(state(pane)).toMatchObject({ phase: 'connected' })
    expect(subscribes()).toHaveLength(4)
  })

  it('counts a refusal once when its frames arrive before the subscribe call settles', async () => {
    host.refusesAtOnce = true
    await openParkedPane()
    expect(subscribes()).toHaveLength(3)
  })

  it('runs one check when the surface goes pending then ready, and re-parks if refused', async () => {
    const pane = await openParkedPane()
    host.surface = 'pending'
    await publish()
    host.surface = 'ready'
    await publish()
    await settle(1_000)
    expect(subscribes()).toHaveLength(4)
    expect(state(pane)).toMatchObject(PARKED)

    const work = workSent()
    await publish(5)
    expect(workSent()).toBe(work)
  })

  it('follows a replacement handle the host publishes', async () => {
    const pane = await openParkedPane()
    host.pty = true
    host.handle = 'terminal-2'
    await publish()
    expect(state(pane)).toMatchObject({ phase: 'connected' })
    expect(subscribes().at(-1)).toBe('terminal-2')
  })

  it('hands the pane to a stale-handle failure, which re-resolves it', async () => {
    const pane = await openParkedPane()
    const lookups = activations.length
    host.failSend('terminal_handle_stale')
    await settle()
    expect(state(pane)).not.toHaveProperty('waitReason')
    expect(activations.length).toBeGreaterThan(lookups)
  })

  it('keeps the park when a late input RPC also finds no PTY', async () => {
    const pane = await openParkedPane()
    const { epoch } = state(pane)
    const seen = pane.states.length
    host.failSend('no_connected_pty')
    await settle(30_000)
    expect(state(pane)).toMatchObject({ ...PARKED, epoch })
    expect(pane.states).toHaveLength(seen)
    expect(subscribes()).toHaveLength(3)
  })

  it('checks once per Reconnect with the user’s intent, re-parks if refused, and wakes a slept terminal', async () => {
    const pane = await openParkedPane()
    const reconnect = async (): Promise<void> => {
      pane.transport.wakeForUse?.()
      pane.transport.retryRecovery?.()
      await settle(1_000)
    }
    activations.length = 0
    await reconnect()
    expect(activations).toEqual(['user'])
    expect(subscribes()).toHaveLength(4)
    expect(state(pane)).toMatchObject(PARKED)
    const work = workSent()
    await settle(60_000)
    expect(workSent()).toBe(work)

    await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    await reconnect()
    expect(subscribes()).toHaveLength(5)
    expect(state(pane)).toMatchObject(PARKED)

    host.userActivationWakes = true
    await reconnect()
    expect(subscribes()).toHaveLength(6)
    expect(state(pane)).toMatchObject({ phase: 'connected' })
  })
})
