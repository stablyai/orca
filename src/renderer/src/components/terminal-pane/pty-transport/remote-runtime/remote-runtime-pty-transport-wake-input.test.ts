import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  installFakeServerPaneHost
} from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import { captureTerminalDropTarget } from '../../input/file-drop/terminal-drop-target'
import { writeTerminalDropPathsToCapturedTarget } from '../../input/file-drop/terminal-drop-path-writer'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn(), setState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  runtimeSubscribe,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitOutput,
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

type PaneOptions = {
  keepTypeAheadThroughWake?: () => boolean
  onTypingDiscardedAtReplacement?: () => void
}

async function createServerPaneTransport(options: PaneOptions = {}) {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true,
    ...options
  })
  onTestFinished(() => transport.destroy?.())
  return transport
}

/** Completes the latest subscribe as a real host does: `subscribed`, then the snapshot. */
async function completeSubscribe(
  count: number,
  inputLedgerId?: string,
  snapshot = 'prompt$ '
): Promise<void> {
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(count))
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: {
      type: 'subscribed',
      streamId,
      capabilities: inputLedgerId ? { inputAck: 1 } : {},
      ...(inputLedgerId ? { inputLedgerId } : {})
    }
  })
  emitSnapshot(streamId, snapshot)
}

/** Records each activation's intent; while `gate` is set, activations wait on it. */
function recordActivations() {
  const intents: string[] = []
  const state: { gate: Promise<void> | null } = { gate: null }
  const answer = runtimeCall.getMockImplementation()!
  runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
    if (request.method === 'session.tabs.activate') {
      const params: unknown = request.params
      intents.push(
        params && typeof params === 'object' && 'intent' in params ? String(params.intent) : ''
      )
      if (state.gate) {
        await state.gate
      }
    }
    return answer(request)
  })
  return { intents, state }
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
    // The pane now shows terminal-2: what is typed at it reaches it.
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
  })

  it('delivers them once, before later keys, when the host slept the old terminal during the open', async () => {
    const { state } = recordActivations()
    let release = (): void => {}
    state.gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const transport = await createServerPaneTransport()
    resolvedPaneHandle = 'terminal-2'
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    transport.sendInput('echo typed\r', 'driving')
    // Another client sleeps the pane's terminal before its first open answers.
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    state.gate = null
    release()
    await completeSubscribe(1)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo typed\recho after\r'))
  })

  it('drops them once the slept terminal was seen live again under the same handle', async () => {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    // An agent pane wakes into the handle it slept with, and the host serves it live.
    const woken = await createServerPaneTransport()
    woken.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(woken.isConnected()).toBe(true))
    woken.destroy?.()
    subscriptionSendBinary.mockClear()
    // Later another client restarts it, while a remounted pane holds keys typed at the old screen.
    resolvedPaneHandle = 'terminal-2'
    const remounted = await createServerPaneTransport()
    remounted.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    remounted.sendInput('echo typed\r', 'driving')
    await completeSubscribe(1)
    await vi.waitFor(() => expect(remounted.isConnected()).toBe(true))
    await vi.waitFor(() => expect(remounted.hasUndeliveredInput?.()).toBe(false))
    remounted.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
  })
})

describe('a server pane against a host that sleeps it', () => {
  let fake: ReturnType<typeof installFakeServerPaneHost>
  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
    fake = installFakeServerPaneHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
  })

  async function advanceUntil(done: () => boolean, maxMs = 60_000): Promise<boolean> {
    for (let elapsed = 0; elapsed < maxMs && !done(); elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50)
    }
    return done()
  }

  const showsTerminal = (
    transport: Awaited<ReturnType<typeof createServerPaneTransport>>,
    terminal: string
  ): boolean =>
    transport.isConnected() &&
    transport.getRecoveryState?.().phase === 'connected' &&
    !fake.host.slept &&
    fake.host.handle === terminal &&
    [...fake.host.streams.values()].includes(terminal)

  function type(transport: { sendInput: (data: string, kind: 'driving') => void }, text: string) {
    for (const key of text) {
      transport.sendInput(key, 'driving')
    }
  }

  async function openPane(terminal = 'terminal-1') {
    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId(terminal, 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    return transport
  }

  /** A pane still mounted when its host slept the terminal, once automatic recovery has asked. */
  async function mountedPaneWhoseTerminalSlept() {
    const transport = await openPane()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-1'))).toBe(true)
    await fake.sleep()
    expect(await advanceUntil(() => fake.host.intents.includes('automatic'))).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    return transport
  }

  it('wakes on a key, and keys typed before and during the wake reach the woken terminal once, in order', async () => {
    const transport = await mountedPaneWhoseTerminalSlept()
    // The open asked as `user` too: only an activation after the sleep is the wake.
    const askedSinceSleep = fake.host.intents.length
    const release = fake.gateUserActivations()
    type(transport, 'echo A\r')
    expect(
      await advanceUntil(() => fake.host.intents.slice(askedSinceSleep).includes('user'))
    ).toBe(true)
    type(transport, 'echo B\r')
    // The wake is held at the host: B was typed while the terminal still slept.
    expect(fake.host.slept).toBe(true)
    release()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    type(transport, 'echo C\r')
    await advanceUntil(() => fake.received('terminal-2').length >= 21, 5_000)
    expect(fake.received('terminal-2')).toBe('echo A\recho B\recho C\r')
    expect(fake.received('terminal-1')).toBe('')
  })

  it('withdraws a dropped path when the terminal wakes as another one, but keeps the typing', async () => {
    const transport = await mountedPaneWhoseTerminalSlept()
    const release = fake.gateUserActivations()
    // All before the drop: typing after it would withdraw it without the wake.
    type(transport, 'echo A B\r')
    const pane = { id: 1, leafId: 'pane:1' }
    const written = writeTerminalDropPathsToCapturedTarget({
      dropTarget: captureTerminalDropTarget(pane, transport),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer only lists the manager's panes.
      manager: { getPanes: () => [pane] } as never,
      paneTransports: new Map([[pane.id, transport]]),
      paths: ['/drops/a.txt'],
      targetShell: 'posix',
      waitsForReconnect: true
    })
    release()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    await expect(written).resolves.toMatchObject({
      writtenIndices: [],
      failureReason: 'target-stale'
    })
    await advanceUntil(() => fake.received('terminal-2').length >= 9, 5_000)
    expect(fake.received('terminal-2')).toBe('echo A B\r')
  })
})

describe('a bound server pane reconnecting', () => {
  beforeEach(resetRemoteRuntimeTransport)

  async function attachForOutput(snapshot: string) {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const transport = await createServerPaneTransport()
    let output = ''
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      callbacks: {
        onData(data) {
          output += data
        }
      }
    })
    await completeSubscribe(1, undefined, snapshot)
    return () => output
  }

  it.each(['empty', 'oversized'])(
    'keeps live output after an %s reconnect snapshot',
    async (kind) => {
      const readOutput = await attachForOutput('prompt$ ')
      emitOutput(latestSubscribePayload().streamId, 'before\x1b]9999;{"state":"')
      subscriptionCallbacks?.onClose?.()
      await completeSubscribe(2, undefined, kind === 'empty' ? '' : 'x'.repeat(2 * 1024 * 1024 + 1))
      emitOutput(latestSubscribePayload().streamId, 'after')
      expect(readOutput()).toBe('prompt$ beforeafter')
    }
  )

  it.each([
    { typed: 'echo typed\r', successor: 'terminal-2', notices: 1, sent: '' },
    { typed: '', successor: 'terminal-2', notices: 0, sent: '' },
    { typed: 'echo typed\r', successor: 'terminal-1', notices: 0, sent: 'echo typed\r' }
  ])(
    'typing "$typed" and binding $successor reports $notices losses',
    async ({ typed, successor, notices, sent }) => {
      const onTypingDiscardedAtReplacement = vi.fn()
      const transport = await createServerPaneTransport({ onTypingDiscardedAtReplacement })
      resolvedPaneHandle = 'terminal-1'
      transport.attach({
        existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
        cols: 80,
        rows: 24,
        callbacks: {}
      })
      await completeSubscribe(1)
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))

      resolvedPaneHandle = successor
      subscriptionCallbacks?.onClose?.()
      if (typed) {
        transport.sendInput(typed, 'driving')
      }
      await completeSubscribe(2)
      await vi.waitFor(() => expect(transport.hasUndeliveredInput?.()).toBe(false))
      transport.sendInput('echo after\r', 'driving')

      await vi.waitFor(() => expect(sentText()).toBe(`${sent}echo after\r`))
      expect(onTypingDiscardedAtReplacement).toHaveBeenCalledTimes(notices)
    }
  )

  it.each([
    { how: 'binds another terminal', replacedBy: 'publish', notices: 1 },
    { how: 'gets its expired SSH terminal replaced', replacedBy: 'recoverPane', notices: 1 },
    { how: 'finds its host restarted', replacedBy: 'restart', notices: 1 },
    { how: 'comes back to the same terminal', replacedBy: null, notices: 0 }
  ])(
    'reports $notices losses for keys the host never confirmed when the pane $how',
    async ({ replacedBy, notices }) => {
      const onTypingDiscardedAtReplacement = vi.fn()
      const transport = await createServerPaneTransport({ onTypingDiscardedAtReplacement })
      const answer = runtimeCall.getMockImplementation()!
      runtimeCall.mockImplementation(async (request: { method: string }) =>
        request.method === 'terminal.recoverPane'
          ? { ok: true, result: { terminal: { handle: 'terminal-2' } } }
          : answer(request)
      )
      transport.attach({
        existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
        cols: 80,
        rows: 24,
        callbacks: {}
      })
      await completeSubscribe(1, 'ledger-1')
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      // The connection still looks alive, so the line is sent, to a terminal that is already gone.
      transport.sendInput('echo typed\r', 'driving')
      await vi.waitFor(() => expect(sentText()).toBe('echo typed\r'))

      if (replacedBy === 'publish') {
        resolvedPaneHandle = 'terminal-2'
      }
      subscriptionCallbacks?.onClose?.()
      if (replacedBy === 'recoverPane') {
        await vi.waitFor(() => expect(subscribeFrameCount()).toBe(2))
        subscriptionCallbacks?.onResponse({
          ok: true,
          result: {
            type: 'error',
            streamId: latestSubscribePayload().streamId,
            message: 'SSH_SESSION_EXPIRED: pty-1'
          }
        })
      }
      await completeSubscribe(
        replacedBy === 'recoverPane' ? 3 : 2,
        replacedBy ? 'ledger-2' : 'ledger-1'
      )
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      subscriptionSendBinary.mockClear()
      transport.sendInput('echo after\r', 'driving')

      await vi.waitFor(() => expect(sentText()).toContain('echo after\r'))
      expect(sentText()).toBe('echo after\r')
      expect(onTypingDiscardedAtReplacement).toHaveBeenCalledTimes(notices)
    }
  )

  it.each([
    { how: 'another terminal', handle: 'terminal-2', ledger: 'ledger-2', notices: 1 },
    {
      how: 'the same terminal name on a restarted host',
      handle: 'terminal-1',
      ledger: 'ledger-2',
      notices: 1
    },
    { how: 'the same terminal', handle: 'terminal-1', ledger: 'ledger-1', notices: 0 }
  ])(
    'reports $notices losses for a line typed after a relay dropped the stream when the pane gets $how',
    async ({ handle, ledger, notices }) => {
      const onTypingDiscardedAtReplacement = vi.fn()
      const transport = await createServerPaneTransport({ onTypingDiscardedAtReplacement })
      transport.attach({
        existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
        cols: 80,
        rows: 24,
        callbacks: {}
      })
      await completeSubscribe(1, 'ledger-1')
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      let failSend = (): void => {}
      const answer = runtimeCall.getMockImplementation()!
      runtimeCall.mockImplementation((request: { method: string }) =>
        request.method === 'terminal.send'
          ? new Promise((resolve) => {
              failSend = () =>
                resolve({
                  ok: false,
                  error: {
                    code: 'remote_runtime_unavailable',
                    message: 'The host is not available.'
                  }
                })
            })
          : answer(request)
      )
      // Any other refusal leaves the pane bound without a stream, so typing goes out as a single call.
      subscriptionCallbacks?.onError?.({ code: 'forbidden', message: 'Not relayed.' })
      transport.sendInput('echo typed\r', 'driving')
      await vi.waitFor(() =>
        expect(runtimeCall).toHaveBeenCalledWith(
          expect.objectContaining({ method: 'terminal.send' })
        )
      )
      resolvedPaneHandle = handle
      failSend()
      await completeSubscribe(2, ledger)
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      transport.sendInput('echo after\r', 'driving')

      await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
      expect(onTypingDiscardedAtReplacement).toHaveBeenCalledTimes(notices)
    }
  )

  it.each([
    { host: 'a host that confirms input', ledger: 'ledger-1', failsAfterReturn: false },
    { host: 'an older host', ledger: undefined, failsAfterReturn: false },
    { host: 'a host that confirms input', ledger: 'ledger-1', failsAfterReturn: true }
  ])(
    'forgets failed lines once $host brings the same terminal back (fails after return: $failsAfterReturn)',
    async ({ ledger, failsAfterReturn }) => {
      const onTypingDiscardedAtReplacement = vi.fn()
      const transport = await createServerPaneTransport({ onTypingDiscardedAtReplacement })
      transport.attach({
        existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
        cols: 80,
        rows: 24,
        callbacks: {}
      })
      await completeSubscribe(1, ledger)
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      const failSends: (() => void)[] = []
      const answer = runtimeCall.getMockImplementation()!
      runtimeCall.mockImplementation((request: { method: string }) =>
        request.method === 'terminal.send'
          ? new Promise((resolve) => {
              failSends.push(() =>
                resolve({
                  ok: false,
                  error: {
                    code: 'remote_runtime_unavailable',
                    message: 'The host is not available.'
                  }
                })
              )
            })
          : answer(request)
      )
      subscriptionCallbacks?.onError?.({ code: 'forbidden', message: 'Not relayed.' })
      transport.sendInput('echo one\r', 'driving')
      await vi.waitFor(() => expect(failSends).toHaveLength(1))
      transport.sendInput('echo two\r', 'driving')
      await vi.waitFor(() => expect(failSends).toHaveLength(2))

      failSends[0]()
      if (!failsAfterReturn) {
        failSends[1]()
      }
      await completeSubscribe(2, ledger)
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      failSends[1]()

      resolvedPaneHandle = 'terminal-2'
      subscriptionCallbacks?.onClose?.()
      await completeSubscribe(3, ledger && 'ledger-2')
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      transport.sendInput('echo after\r', 'driving')

      await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
      expect(onTypingDiscardedAtReplacement).not.toHaveBeenCalled()
    }
  )

  it.each([
    { when: 'before new keys', typedInReplacement: '' },
    { when: 'as new keys arrive', typedInReplacement: 'echo new\r' }
  ])(
    'reports held keys once, $when, when the host replaces an expired SSH terminal',
    async ({ typedInReplacement }) => {
      const onTypingDiscardedAtReplacement = vi.fn()
      const transport = await createServerPaneTransport({ onTypingDiscardedAtReplacement })
      const answer = runtimeCall.getMockImplementation()!
      runtimeCall.mockImplementation(async (request: { method: string }) =>
        request.method === 'terminal.recoverPane'
          ? { ok: true, result: { terminal: { handle: 'terminal-2' } } }
          : answer(request)
      )
      transport.attach({
        existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
        cols: 80,
        rows: 24,
        callbacks: {}
      })
      await completeSubscribe(1)
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))

      subscriptionCallbacks?.onClose?.()
      transport.sendInput('echo typed\r', 'driving')
      await vi.waitFor(() => expect(subscribeFrameCount()).toBe(2))
      subscriptionCallbacks?.onResponse({
        ok: true,
        result: {
          type: 'error',
          streamId: latestSubscribePayload().streamId,
          message: 'SSH_SESSION_EXPIRED: pty-1'
        }
      })
      await vi.waitFor(() => expect(latestSubscribePayload().terminal).toBe('terminal-2'))
      if (typedInReplacement) {
        transport.sendInput(typedInReplacement, 'driving')
      }
      await completeSubscribe(3)
      await vi.waitFor(() => expect(transport.hasUndeliveredInput?.()).toBe(false))
      transport.sendInput('echo after\r', 'driving')

      await vi.waitFor(() => expect(sentText()).toBe(`${typedInReplacement}echo after\r`))
      expect(onTypingDiscardedAtReplacement).toHaveBeenCalledTimes(1)
    }
  )

  it('retries the stream when subscribing to the replacement of an expired SSH terminal fails', async () => {
    const transport = await createServerPaneTransport()
    const answer = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string }) => {
      if (request.method === 'terminal.recoverPane') {
        resolvedPaneHandle = 'terminal-2'
        return { ok: true, result: { terminal: { handle: 'terminal-2' } } }
      }
      return answer(request)
    })
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))

    runtimeSubscribe.mockRejectedValueOnce(
      Object.assign(new Error('The host is not available.'), {
        code: 'remote_runtime_unavailable'
      })
    )
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: {
        type: 'error',
        streamId: latestSubscribePayload().streamId,
        message: 'SSH_SESSION_EXPIRED: pty-1'
      }
    })
    await completeSubscribe(2)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))

    expect(latestSubscribePayload().terminal).toBe('terminal-2')
  })
})
