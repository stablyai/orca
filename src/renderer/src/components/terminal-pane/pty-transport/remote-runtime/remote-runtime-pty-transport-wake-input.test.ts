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

/** Opens a server pane that names `terminal-1` while the host hands it `terminal-2`, typing before it binds. */
async function openPaneTypingBeforeBind() {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true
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
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId: latestSubscribePayload().streamId, capabilities: {} }
  })
  emitSnapshot(latestSubscribePayload().streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  return transport
}

describe('keys typed while a server pane opens onto a different terminal', () => {
  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
  })

  it('drops them when the old terminal was not slept, as after a restart by another client', async () => {
    const transport = await openPaneTypingBeforeBind()
    // Settled: the hold let go of what it had, so nothing more can be sent from it.
    await vi.waitFor(() => expect(transport.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).not.toContain('echo typed')
  })

  it('delivers them once, before later keys, when the host slept the old terminal', async () => {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    const transport = await openPaneTypingBeforeBind()
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo typed\recho after\r'))
  })
})
