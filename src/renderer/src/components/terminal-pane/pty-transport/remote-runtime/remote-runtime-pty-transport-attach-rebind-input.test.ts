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

/** Attaches a pane that names `terminal-1` while the host binds `terminal-2`, typing before the bind. */
async function attachOntoDifferentTerminal(tabId: string) {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const onTypingDiscardedBeforeBind = vi.fn()
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId,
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

  // Server panes bind in attachHostSessionMirror; other panes in adoptResolvedHostPane.
  it.each(['web-terminal-host-tab-1', 'tab-1'])(
    'drops old keys with the notice and sends new keys to the new terminal (%s)',
    async (tabId) => {
      const { transport, onTypingDiscardedBeforeBind } = await attachOntoDifferentTerminal(tabId)
      // Keys typed against the old screen never reach its replacement (#10065).
      await vi.waitFor(() => expect(onTypingDiscardedBeforeBind).toHaveBeenCalledTimes(1))
      transport.sendInput('echo after\r', 'driving')
      await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
    }
  )
})
