import { vi } from 'vitest'
import type { Mock } from 'vitest'
import {
  createTerminalStreamFixtures,
  type MultiplexSubscriptionCallbacks
} from './remote-runtime-pty-transport-stream-fixtures'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'

/**
 * Test files keep `subscriptionCallbacks`/`resolvedPaneHandle` as their own bindings so specs can
 * reassign them; the harness reaches them through these accessors.
 */
type RemoteRuntimeTransportBindings = {
  getCallbacks: () => MultiplexSubscriptionCallbacks
  setCallbacks: (callbacks: MultiplexSubscriptionCallbacks) => void
  getResolvedPaneHandle: () => string
  setResolvedPaneHandle: (handle: string) => void
}

export function readyHostSessionInventoryResponse(
  terminal: string,
  hostTabId = 'host-tab-1'
): unknown {
  return {
    ok: true,
    result: {
      worktree: 'wt-1',
      publicationEpoch: 'epoch-ready',
      snapshotVersion: 2,
      activeGroupId: null,
      activeTabId: `${hostTabId}::pane:1`,
      activeTabType: 'terminal',
      tabs: [
        {
          type: 'terminal',
          id: `${hostTabId}::pane:1`,
          parentTabId: hostTabId,
          leafId: 'pane:1',
          title: 'Terminal',
          isActive: true,
          status: 'ready',
          terminal
        }
      ]
    }
  }
}

export type RemoteRuntimeTransportMocks = {
  // Why: specs re-implement these with their own request/callback shapes, so keep the loose spy type.
  runtimeCall: Mock
  runtimeSubscribe: Mock
  refreshSessionTabsSnapshot: Mock<() => Promise<void>>
  subscriptionSendBinary: Mock<(bytes: Uint8Array<ArrayBufferLike>) => void>
  /** Re-arms the module registry, window stubs and default RPC implementations between specs. */
  resetRemoteRuntimeTransport: () => void
} & ReturnType<typeof createTerminalStreamFixtures>

/** Runtime-environment RPC/subscribe doubles shared by the remote runtime PTY transport specs. */
export function createRemoteRuntimeTransportMocks(
  bindings: RemoteRuntimeTransportBindings
): RemoteRuntimeTransportMocks {
  const runtimeCall = vi.fn()
  const runtimeSubscribe = vi.fn()
  const refreshSessionTabsSnapshot = vi.fn(async () => {})
  const subscriptionSendBinary = vi.fn()
  const streamFixtures = createTerminalStreamFixtures({
    getCallbacks: bindings.getCallbacks,
    sendBinary: subscriptionSendBinary
  })

  function resetRemoteRuntimeTransport(): void {
    vi.resetModules()
    vi.doUnmock(
      '../../../../runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry'
    )
    vi.doMock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
      refreshWebRuntimeSessionTabsSnapshot: refreshSessionTabsSnapshot
    }))
    vi.clearAllMocks()
    bindings.setCallbacks(null)
    bindings.setResolvedPaneHandle('terminal-1')
    subscriptionSendBinary.mockReset()
    refreshSessionTabsSnapshot.mockClear()
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        const params = request.params as { tabId: string; leafId?: string }
        const resolvedLeafId = params.leafId ?? 'pane:1'
        return {
          ok: true,
          result: {
            worktree: 'id:wt-1',
            publicationEpoch: 'epoch-1',
            snapshotVersion: 1,
            activeGroupId: 'group-1',
            activeTabId: `${params.tabId}::${resolvedLeafId}`,
            activeTabType: 'terminal',
            tabs: [
              {
                type: 'terminal',
                id: `${params.tabId}::${resolvedLeafId}`,
                parentTabId: params.tabId,
                leafId: resolvedLeafId,
                title: 'Terminal',
                isActive: true,
                status: 'ready',
                terminal: bindings.getResolvedPaneHandle()
              }
            ]
          }
        }
      }
      if (request.method === 'terminal.resolvePane') {
        const params = request.params as { paneKey: string; worktreeId: string }
        const separator = params.paneKey.indexOf(':')
        const handle = bindings.getResolvedPaneHandle()
        return {
          ok: true,
          result: {
            terminal: {
              handle,
              tabId: params.paneKey.slice(0, separator),
              leafId: params.paneKey.slice(separator + 1),
              worktreeId: params.worktreeId
            }
          }
        }
      }
      return { ok: true, result: { terminal: { handle: 'terminal-1' } } }
    })
    runtimeSubscribe.mockImplementation(
      async (_args: unknown, callbacks: MultiplexSubscriptionCallbacks) => {
        bindings.setCallbacks(callbacks)
        queueMicrotask(streamFixtures.emitMultiplexReady)
        return { unsubscribe: vi.fn(), sendBinary: subscriptionSendBinary }
      }
    )
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          call: runtimeCall,
          subscribe: runtimeSubscribe
        }
      }
    })
  }

  return {
    runtimeCall,
    runtimeSubscribe,
    refreshSessionTabsSnapshot,
    subscriptionSendBinary,
    resetRemoteRuntimeTransport,
    ...streamFixtures
  }
}

type FakeServerPaneHostState = {
  slept: boolean
  handle: string
  minted: number
  intents: string[]
  /** While set, a non-automatic activation (the user's wake) waits at the host. */
  userActivationGate: Promise<void> | null
  streams: Map<number, string>
  inputs: Map<string, string>
}

/**
 * A paired host owning one pane (host-tab-1::pane:1). Sleeping stops its terminal; only an activation
 * that is not `automatic` wakes it, into the next handle (terminal-2, ...), as the real host does.
 * It answers subscribes and records each input byte against the terminal it reached.
 */
export function installFakeServerPaneHost(
  mocks: Pick<
    RemoteRuntimeTransportMocks,
    'runtimeCall' | 'subscriptionSendBinary' | 'emitSnapshot'
  >,
  getCallbacks: () => MultiplexSubscriptionCallbacks
) {
  const host: FakeServerPaneHostState = {
    slept: false,
    handle: 'terminal-1',
    minted: 1,
    intents: [],
    userActivationGate: null,
    streams: new Map(),
    inputs: new Map()
  }
  let version = 1
  const snapshot = (): unknown => ({
    worktree: 'wt-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: ++version,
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
  mocks.runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
    const params: unknown = request.params
    const intent =
      params &&
      typeof params === 'object' &&
      'intent' in params &&
      typeof params.intent === 'string'
        ? params.intent
        : 'none'
    if (request.method === 'session.tabs.activate') {
      host.intents.push(intent)
      if (intent !== 'automatic' && host.userActivationGate) {
        await host.userActivationGate
      }
      // Old clients omit intent; the host treats that as the user's open (tab-activation-intent.ts).
      if (host.slept && intent !== 'automatic') {
        host.slept = false
        host.handle = `terminal-${++host.minted}`
      }
      return { ok: true, result: snapshot() }
    }
    if (request.method === 'session.tabs.list') {
      return { ok: true, result: snapshot() }
    }
    if (request.method === 'terminal.resolvePane') {
      const terminal = host.slept
        ? null
        : { handle: host.handle, tabId: 'host-tab-1', leafId: 'pane:1', worktreeId: 'wt-1' }
      return { ok: true, result: { terminal } }
    }
    if (
      request.method === 'terminal.send' &&
      params &&
      typeof params === 'object' &&
      'terminal' in params &&
      'text' in params
    ) {
      const terminal = String(params.terminal)
      host.inputs.set(terminal, received(terminal) + String(params.text))
      return { ok: true, result: { send: { accepted: true } } }
    }
    return { ok: true, result: {} }
  })
  mocks.subscriptionSendBinary.mockImplementation((bytes: Uint8Array<ArrayBufferLike>) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode === TerminalStreamOpcode.Subscribe) {
      const { streamId, terminal } = decodeTerminalStreamJson<{
        streamId: number
        terminal: string
      }>(frame.payload)!
      host.streams.set(streamId, terminal)
      const live = !host.slept && terminal === host.handle
      queueMicrotask(() => {
        if (live) {
          getCallbacks()?.onResponse({
            ok: true,
            result: { type: 'subscribed', streamId, capabilities: {} }
          })
          mocks.emitSnapshot(streamId, 'prompt$ ')
        } else {
          endStream(streamId, 'exited')
        }
      })
    } else if (frame?.opcode === TerminalStreamOpcode.Input) {
      const terminal = host.streams.get(frame.streamId) ?? `stream-${frame.streamId}`
      host.inputs.set(terminal, received(terminal) + decodeTerminalStreamText(frame.payload))
    }
  })
  function received(terminal: string): string {
    return host.inputs.get(terminal) ?? ''
  }
  function endStream(streamId: number, verdict: 'exited' | 'unverifiable'): void {
    getCallbacks()?.onResponse({ ok: true, result: { type: 'end', streamId, verdict } })
  }
  const streamOf = (terminal: string): number =>
    [...host.streams].findLast(([, t]) => t === terminal)![0]
  async function announceSleep(handle: string): Promise<void> {
    const { applyHostWorkspaceRowEvent } =
      await import('@/app-shell/ipc-events/workspace-catalog/worktree-metadata-set-events')
    applyHostWorkspaceRowEvent('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: [handle]
    })
  }
  return {
    host,
    received,
    announceSleep,
    /** Its terminal stops (the live stream ends), then every client hears the sleep. */
    async sleep(): Promise<void> {
      const slept = host.handle
      host.slept = true
      endStream(streamOf(slept), 'exited')
      await announceSleep(slept)
    },
    /** Another client restarts the terminal: the live stream ends and the host serves the next one. */
    restartElsewhere(): void {
      const previous = host.handle
      host.handle = `terminal-${++host.minted}`
      endStream(streamOf(previous), 'exited')
    },
    gateUserActivations(): () => void {
      let release = (): void => {}
      host.userActivationGate = new Promise<void>((resolve) => {
        release = () => {
          host.userActivationGate = null
          resolve()
        }
      })
      return release
    }
  }
}
