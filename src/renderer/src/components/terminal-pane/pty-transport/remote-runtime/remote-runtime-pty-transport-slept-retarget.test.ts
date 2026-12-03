import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  decodeTerminalStreamText,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

const layoutOwner = vi.hoisted(() => ({ isMain: false }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return layoutOwner.isMain
  }
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

type ClientEnv = 'env-client-1' | 'env-client-2'

type SharedHostState = {
  slept: boolean
  handle: string
  incarnationId: string
  minted: number
  version: number
  intentsByEnv: Map<ClientEnv, string[]>
  clientGates: Map<ClientEnv, Promise<void>>
  callbacksByEnv: Map<ClientEnv, MultiplexSubscriptionCallbacks>
  streamsByEnv: Map<ClientEnv, Map<number, string>>
  inputsByHandle: Map<string, string>
}

function createTwoClientPairedHostHarness() {
  const host: SharedHostState = {
    slept: false,
    handle: 'terminal-A',
    incarnationId: 'inc-A',
    minted: 1,
    version: 1,
    intentsByEnv: new Map([
      ['env-client-1', []],
      ['env-client-2', []]
    ]),
    clientGates: new Map(),
    callbacksByEnv: new Map(),
    streamsByEnv: new Map([
      ['env-client-1', new Map()],
      ['env-client-2', new Map()]
    ]),
    inputsByHandle: new Map()
  }

  const refreshSessionTabsSnapshot = vi.fn(async () => {})

  const snapshot = () => ({
    worktree: 'wt-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: ++host.version,
    activeGroupId: null,
    activeTabId: 'host-tab-1::pane:1',
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: 'host-tab-1::pane:1',
        parentTabId: 'host-tab-1',
        leafId: 'pane:1',
        title: 'Terminal',
        isActive: true,
        ...(host.slept
          ? { status: 'pending-handle', terminal: null }
          : { status: 'ready', terminal: host.handle })
      }
    ]
  })

  const emitSnapshot = (env: ClientEnv, streamId: number, text: string) => {
    const callbacks = host.callbacksByEnv.get(env)
    callbacks?.onBinary?.(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.SnapshotStart,
        streamId,
        seq: 1,
        payload: encodeTerminalStreamJson({ kind: 'scrollback' })
      })
    )
    callbacks?.onBinary?.(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.SnapshotChunk,
        streamId,
        seq: 2,
        payload: encodeTerminalStreamText(text)
      })
    )
    callbacks?.onBinary?.(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.SnapshotEnd,
        streamId,
        seq: 3,
        payload: new Uint8Array()
      })
    )
  }

  const endStream = (env: ClientEnv, streamId: number, verdict: 'exited' | 'unverifiable') => {
    host.callbacksByEnv.get(env)?.onResponse({
      ok: true,
      result: { type: 'end', streamId, verdict }
    })
  }

  const announceSleepEvent = async (
    envs: readonly ClientEnv[],
    phase: 'committed' | 'woken',
    handles: string[]
  ) => {
    const { applyHostWorkspaceRowEvent } =
      await import('@/hooks/ipc-events/workspace-catalog/worktree-metadata-set-events')
    for (const env of envs) {
      applyHostWorkspaceRowEvent(env, {
        type: 'worktreeTerminalSleepState',
        worktreeId: 'wt-1',
        generation: 1,
        phase,
        ptyIds: ['pty-A'],
        terminalHandles: handles
      })
    }
  }

  const runtimeCall = vi.fn(
    async (request: { selector: ClientEnv; method: string; params?: unknown }) => {
      const env = request.selector
      const params: unknown = request.params
      const intent =
        params &&
        typeof params === 'object' &&
        'intent' in params &&
        typeof params.intent === 'string'
          ? params.intent
          : 'none'

      if (request.method === 'session.tabs.activate') {
        host.intentsByEnv.get(env)!.push(intent)
        const gate = host.clientGates.get(env)
        if (intent !== 'automatic' && gate) {
          await gate
        }
        if (host.slept && intent !== 'automatic') {
          const sleptHandle = host.handle
          host.slept = false
          host.minted += 1
          host.handle = host.minted === 2 ? 'terminal-B' : `terminal-${host.minted}`
          host.incarnationId = host.minted === 2 ? 'inc-B' : `inc-${host.minted}`
          await announceSleepEvent(['env-client-1', 'env-client-2'], 'woken', [sleptHandle])
        }
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'session.tabs.list') {
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'terminal.resolvePane') {
        return {
          ok: true,
          result: {
            terminal: host.slept
              ? null
              : {
                  handle: host.handle,
                  incarnationId: host.incarnationId,
                  tabId: 'host-tab-1',
                  leafId: 'pane:1',
                  worktreeId: 'wt-1'
                }
          }
        }
      }
      return { ok: true, result: {} }
    }
  )

  const runtimeSubscribe = vi.fn(
    async (args: { selector: ClientEnv }, callbacks: MultiplexSubscriptionCallbacks) => {
      const env = args.selector
      host.callbacksByEnv.set(env, callbacks)
      queueMicrotask(() => {
        callbacks?.onResponse({ ok: true, result: { type: 'ready' } })
      })
      const sendBinary = vi.fn((bytes: Uint8Array<ArrayBufferLike>) => {
        const frame = decodeTerminalStreamFrame(bytes)
        if (!frame) {
          return
        }
        if (frame.opcode === TerminalStreamOpcode.Subscribe) {
          const { streamId, terminal } = decodeTerminalStreamJson<{
            streamId: number
            terminal: string
          }>(frame.payload)!
          host.streamsByEnv.get(env)!.set(streamId, terminal)
          const live = !host.slept && terminal === host.handle
          const currentIncarnation = host.incarnationId
          queueMicrotask(() => {
            if (live) {
              callbacks?.onResponse({
                ok: true,
                result: {
                  type: 'subscribed',
                  streamId,
                  incarnationId: currentIncarnation,
                  capabilities: {}
                }
              })
              emitSnapshot(env, streamId, `prompt[${terminal}] $ `)
            } else {
              endStream(env, streamId, 'exited')
            }
          })
        } else if (frame.opcode === TerminalStreamOpcode.Input) {
          const terminal = host.streamsByEnv.get(env)!.get(frame.streamId) ?? 'unknown'
          const prev = host.inputsByHandle.get(terminal) ?? ''
          host.inputsByHandle.set(terminal, prev + decodeTerminalStreamText(frame.payload))
        }
      })
      return { unsubscribe: vi.fn(), sendBinary }
    }
  )

  const reset = async () => {
    vi.resetModules()
    vi.doUnmock(
      '../../../../runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry'
    )
    vi.doMock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
      refreshWebRuntimeSessionTabsSnapshot: refreshSessionTabsSnapshot
    }))
    vi.clearAllMocks()
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          call: runtimeCall,
          subscribe: runtimeSubscribe
        }
      }
    })
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
  }

  const gateClientActivation = (env: ClientEnv) => {
    let release = (): void => {}
    host.clientGates.set(
      env,
      new Promise<void>((resolve) => {
        release = () => {
          host.clientGates.delete(env)
          resolve()
        }
      })
    )
    return release
  }

  const sleepHostPane = async () => {
    const sleptHandle = host.handle
    host.slept = true
    for (const [env, streams] of host.streamsByEnv) {
      for (const [streamId, handle] of streams) {
        if (handle === sleptHandle) {
          endStream(env, streamId, 'exited')
        }
      }
    }
    await announceSleepEvent(['env-client-1', 'env-client-2'], 'committed', [sleptHandle])
  }

  const dropClientStream = (env: ClientEnv) => {
    host.callbacksByEnv.get(env)?.onClose?.()
  }

  const restartHostPaneInto = (nextHandle: string, nextIncarnation: string) => {
    const previousHandle = host.handle
    host.handle = nextHandle
    host.incarnationId = nextIncarnation
    for (const [env, streams] of host.streamsByEnv) {
      for (const [streamId, handle] of streams) {
        if (handle === previousHandle) {
          endStream(env, streamId, 'exited')
        }
      }
    }
  }

  const received = (handle: string) => host.inputsByHandle.get(handle) ?? ''

  return {
    host,
    reset,
    gateClientActivation,
    sleepHostPane,
    dropClientStream,
    restartHostPaneInto,
    received
  }
}

async function createPairedMirrorTransport(env: ClientEnv) {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport(env, {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true
  })
  onTestFinished(() => transport.destroy?.())
  return transport
}

function typeText(
  transport: { sendInput: (data: string, kind: 'driving') => void },
  text: string
): void {
  for (const ch of text) {
    transport.sendInput(ch, 'driving')
  }
}

async function advanceUntil(done: () => boolean, maxMs = 15_000): Promise<boolean> {
  for (let elapsed = 0; elapsed < maxMs && !done(); elapsed += 50) {
    await vi.advanceTimersByTimeAsync(50)
  }
  return done()
}

describe('paired mirrored pane held-input retargeting across sleep/wake/restart (STA-22534)', () => {
  let harness: ReturnType<typeof createTwoClientPairedHostHarness>

  beforeEach(async () => {
    layoutOwner.isMain = false
    harness = createTwoClientPairedHostHarness()
    await harness.reset()
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
  })

  it('drops held typing on attachHostSessionMirror when switch is off after wake B and restart C', async () => {
    await harness.sleepHostPane()

    const releaseClient1 = harness.gateClientActivation('env-client-1')
    const client1 = await createPairedMirrorTransport('env-client-1')
    client1.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    typeText(client1, 'rm -rf /intended-for-A\r')
    expect(client1.hasUndeliveredInput?.()).toBe(true)

    const client2 = await createPairedMirrorTransport('env-client-2')
    client2.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-2'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    expect(
      await advanceUntil(() => client2.isConnected() && harness.host.handle === 'terminal-B')
    ).toBe(true)

    harness.restartHostPaneInto('terminal-C', 'inc-C')

    releaseClient1()
    expect(await advanceUntil(() => client1.isConnected())).toBe(true)
    expect(await advanceUntil(() => client1.hasUndeliveredInput?.() === false)).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(harness.received('terminal-C')).toBe('')

    typeText(client1, 'echo after\r')
    expect(await advanceUntil(() => harness.received('terminal-C') === 'echo after\r')).toBe(true)
    expect(harness.received('terminal-A')).toBe('')
    expect(harness.received('terminal-B')).toBe('')
  })

  it('drops held typing on resubscribeAfterTransportClose when switch is off after wake B and restart C', async () => {
    const client1 = await createPairedMirrorTransport('env-client-1')
    client1.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    expect(await advanceUntil(() => client1.isConnected())).toBe(true)

    await harness.sleepHostPane()
    expect(await advanceUntil(() => client1.getRecoveryState?.().phase !== 'connected')).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(harness.host.slept).toBe(true)

    const askedSinceSleep = harness.host.intentsByEnv.get('env-client-1')!.length
    const releaseClient1 = harness.gateClientActivation('env-client-1')
    typeText(client1, 'echo typed-at-A\r')
    expect(client1.hasUndeliveredInput?.()).toBe(true)
    expect(
      await advanceUntil(() =>
        harness.host.intentsByEnv.get('env-client-1')!.slice(askedSinceSleep).includes('user')
      )
    ).toBe(true)

    const client2 = await createPairedMirrorTransport('env-client-2')
    client2.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-2'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    expect(
      await advanceUntil(() => client2.isConnected() && harness.host.handle === 'terminal-B')
    ).toBe(true)
    harness.restartHostPaneInto('terminal-C', 'inc-C')

    releaseClient1()
    expect(await advanceUntil(() => client1.isConnected())).toBe(true)
    expect(await advanceUntil(() => client1.hasUndeliveredInput?.() === false)).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(harness.received('terminal-C')).toBe('')

    typeText(client1, 'echo after\r')
    expect(await advanceUntil(() => harness.received('terminal-C') === 'echo after\r')).toBe(true)
    expect(harness.received('terminal-A')).toBe('')
    expect(harness.received('terminal-B')).toBe('')
  })

  it('still delivers held keys on same-handle attach and reconnect when switch is off', async () => {
    const releaseAttach = harness.gateClientActivation('env-client-1')
    const client1 = await createPairedMirrorTransport('env-client-1')
    client1.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    typeText(client1, 'echo prebind\r')
    releaseAttach()
    expect(await advanceUntil(() => client1.isConnected())).toBe(true)
    expect(await advanceUntil(() => harness.received('terminal-A') === 'echo prebind\r')).toBe(true)

    const releaseReconnect = harness.gateClientActivation('env-client-1')
    harness.dropClientStream('env-client-1')
    expect(await advanceUntil(() => client1.getRecoveryState?.().phase !== 'connected')).toBe(true)
    typeText(client1, 'echo reconnect\r')
    releaseReconnect()
    expect(await advanceUntil(() => client1.isConnected())).toBe(true)
    expect(
      await advanceUntil(() => harness.received('terminal-A') === 'echo prebind\recho reconnect\r')
    ).toBe(true)
  })

  it('preserves wake typeahead retargeting on attach and reconnect when switch is on', async () => {
    layoutOwner.isMain = true
    await harness.reset()

    await harness.sleepHostPane()
    const releaseOpen = harness.gateClientActivation('env-client-1')
    const opened = await createPairedMirrorTransport('env-client-1')
    opened.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-A', 'env-client-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    typeText(opened, 'echo woken-open\r')
    releaseOpen()
    expect(await advanceUntil(() => opened.isConnected())).toBe(true)
    expect(await advanceUntil(() => harness.received('terminal-B') === 'echo woken-open\r')).toBe(
      true
    )

    await harness.sleepHostPane()
    expect(await advanceUntil(() => opened.getRecoveryState?.().phase !== 'connected')).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    const releaseReconnect = harness.gateClientActivation('env-client-1')
    typeText(opened, 'echo woken-reconnect\r')
    releaseReconnect()
    expect(await advanceUntil(() => opened.isConnected())).toBe(true)
    expect(
      await advanceUntil(() => harness.received('terminal-3') === 'echo woken-reconnect\r')
    ).toBe(true)
  })
})
