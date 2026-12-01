import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  runtimeSubscribe,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
  subscribeFrameCount,
  resetRemoteRuntimeTransport
} = createRemoteRuntimeTransportMocks({
  getCallbacks: () => subscriptionCallbacks,
  setCallbacks: (callbacks) => {
    subscriptionCallbacks = callbacks
  },
  getResolvedPaneHandle: () => resolvedPaneHandle,
  setResolvedPaneHandle: (handle) => {
    resolvedPaneHandle = handle
  }
})

function sentText(): string {
  return subscriptionSendBinary.mock.calls
    .map(([bytes]) => decodeTerminalStreamFrame(bytes))
    .filter((frame) => frame?.opcode === TerminalStreamOpcode.Input)
    .map((frame) => decodeTerminalStreamText(frame!.payload))
    .join('')
}

/** Attaches a server pane that names `terminal-1` while the host binds `terminal-2`, typing before the bind. */
async function attachOntoDifferentTerminal() {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const onTypingDiscardedBeforeBind = vi.fn()
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true,
    onTypingDiscardedBeforeBind
  })
  onTestFinished(() => transport.destroy?.())
  resolvedPaneHandle = 'terminal-2'
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: {}
  })
  transport.sendInput('echo typed\r', 'driving')
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  return { transport, onTypingDiscardedBeforeBind }
}

describe('attach onto a terminal other than the one the pane named', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
  })

  // A server pane binds in attachHostSessionMirror, the path that swallowed later typing.
  it('drops old keys with the notice and sends new keys to the new terminal', async () => {
    const { transport, onTypingDiscardedBeforeBind } = await attachOntoDifferentTerminal()
    // Keys typed against the old screen never reach its replacement (#10065).
    await vi.waitFor(() => expect(onTypingDiscardedBeforeBind).toHaveBeenCalledTimes(1))
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
  })
})

describe('passive managed WSL Codex restore', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
  })

  it('holds a stale saved terminal before opening the stream or calling the host', async () => {
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    window.api.runtimeEnvironments.resolvePairedCodexRestore = async () => {
      throw new Error('terminal_spawn_deferred:user_resume_required')
    }
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'pane:1'
    })
    onTestFinished(() => transport.destroy?.())
    const onSpawnDeferred = vi.fn()
    await expect(
      transport.connect({
        url: '',
        cols: 80,
        rows: 24,
        sessionId: toRemoteRuntimePtyId('stale-terminal', 'env-1'),
        wslHistoryPassiveRestore: true,
        callbacks: { onSpawnDeferred }
      })
    ).resolves.toBeUndefined()
    expect(onSpawnDeferred).toHaveBeenCalledWith('user_resume_required')
    expect(runtimeCall).not.toHaveBeenCalled()
    expect(runtimeSubscribe).not.toHaveBeenCalled()
  })

  it('attaches the proven pane without requiring a saved terminal ID or a create', async () => {
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    window.api.runtimeEnvironments.resolvePairedCodexRestore = async () => ({
      handle: 'proven-terminal',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'pane:1',
      connected: true,
      ptyId: 'proven-pty'
    })
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'pane:1'
    })
    onTestFinished(() => transport.destroy?.())
    const connected = transport.connect({
      url: '',
      cols: 80,
      rows: 24,
      wslHistoryPassiveRestore: true,
      callbacks: {}
    })
    await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
    const streamId = latestSubscribePayload().streamId
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: { type: 'subscribed', streamId, capabilities: {} }
    })
    emitSnapshot(streamId, 'ok')
    await expect(connected).resolves.toMatchObject({
      id: toRemoteRuntimePtyId('proven-terminal', 'env-1'),
      isReattach: true
    })
    expect(runtimeCall).not.toHaveBeenCalled()
  })
})
