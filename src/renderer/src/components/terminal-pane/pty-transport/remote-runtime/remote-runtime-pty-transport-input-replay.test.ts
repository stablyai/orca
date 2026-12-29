import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamFrame
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { runTerminalPasteOperationWithTimeout } from '../../input/paste/terminal-paste-operation-timeout'
import { writeTerminalPastePtyInput } from '../../input/paste/terminal-pty-paste-writer'
import { executeTerminalPastePlan } from '../../input/paste/terminal-paste-executor'
import type { TerminalPastePlan } from '../../input/paste/terminal-paste-model'
import { captureTerminalDropTarget } from '../../input/file-drop/terminal-drop-target'
import { writeTerminalDropPathsToCapturedTarget } from '../../input/file-drop/terminal-drop-path-writer'
import type { PtyTransport } from '../pty-transport-types'
import { TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS } from '../../input/paste/terminal-paste-limits'

const appStore = vi.hoisted(() => ({
  getState: vi.fn(() => {
    throw new Error('These transport fixtures must not read app-store ownership')
  })
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: appStore.getState } }))

afterEach(() => {
  expect(appStore.getState).not.toHaveBeenCalled()
})

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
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

type SentInput = { seq: number; text: string }

/** Input frames sent after the `subscribeCount`-th Subscribe frame (stream ids restart per connection). */
function sentInputs(subscribeCount = 0): SentInput[] {
  let subscribes = 0
  return subscriptionSendBinary.mock.calls.flatMap(([bytes]) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode === TerminalStreamOpcode.Subscribe) {
      subscribes += 1
    }
    return frame?.opcode === TerminalStreamOpcode.Input && subscribes >= subscribeCount
      ? [{ seq: frame.seq, text: decodeTerminalStreamText(frame.payload) }]
      : []
  })
}

function sentText(): string {
  return sentInputs()
    .map((input) => input.text)
    .join('')
}

/** Real hosts publish `subscribed` before the snapshot that completes the attach. */
function attachStream(
  streamId: number,
  capabilities: Record<string, 1>,
  inputLedgerId = 'ledger-1'
): void {
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: {
      type: 'subscribed',
      streamId,
      capabilities,
      ...(capabilities.inputAck ? { inputLedgerId } : {})
    }
  })
  emitSnapshot(streamId, 'prompt$ ')
}

function emitInputAck(streamId: number, seq: number, payload = new Uint8Array()): void {
  subscriptionCallbacks?.onBinary?.(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.InputAck,
      streamId,
      seq,
      payload
    })
  )
}

/** Makes the `failAt`-th Input frame sent from now on throw, as a socket that died mid-write does. */
function failInputFrame(failAt: number): void {
  let inputs = 0
  subscriptionSendBinary.mockImplementation((bytes: Uint8Array) => {
    if (decodeTerminalStreamFrame(bytes)?.opcode === TerminalStreamOpcode.Input) {
      inputs += 1
      if (inputs === failAt) {
        subscriptionSendBinary.mockImplementation(() => {})
        throw new Error('socket closed')
      }
    }
  })
}

/** One chunked-paste write, bounded by the remote paste timeout like the paste executor's. */
function pasteChunk(transport: Parameters<typeof writeTerminalPastePtyInput>[0], data: string) {
  return runTerminalPasteOperationWithTimeout(
    (signal) => writeTerminalPastePtyInput(transport, data, 'driving', signal),
    TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS
  )
}

function chunkedPastePlan(body: string): TerminalPastePlan {
  return {
    target: {
      kind: 'terminal',
      paneId: 1,
      leafId: 'pane:1',
      ptyId: 'remote:terminal-1',
      runtime: { platform: 'linux', runtimeKey: 'remote', kind: 'remote-runtime' }
    },
    payload: {
      plainText: body,
      source: 'keyboard',
      byteLength: body.length,
      lineCount: body.split('\n').length - 1,
      hasRichText: false,
      hasControlSequences: false,
      lineEndingByteLength: body.split('\n').length - 1
    },
    mode: 'chunked',
    newlinePolicy: 'preserve',
    runtimeKey: 'remote',
    bracketed: true,
    redactedDiagnostic: ''
  }
}

async function connectPane(
  capabilities: Record<string, 1>,
  options: { environmentId?: string; onTypingDiscardedAtReplacement?: () => void } = {}
) {
  const { environmentId = 'env-1', onTypingDiscardedAtReplacement } = options
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport(environmentId, {
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    leafId: 'pane:1',
    onTypingDiscardedAtReplacement
  })
  onTestFinished(() => transport.destroy?.())
  transport.attach({ existingPtyId: 'remote:terminal-1', cols: 80, rows: 24, callbacks: {} })
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  const streamId = latestSubscribePayload().streamId
  attachStream(streamId, capabilities)
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  return { transport, streamId }
}

async function reconnect(
  capabilities: Record<string, 1>,
  attempt: number,
  inputLedgerId?: string
): Promise<void> {
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(attempt))
  attachStream(latestSubscribePayload().streamId, capabilities, inputLedgerId)
}

type Loss = { key: string; lost: 'input' | 'ack'; hostRestarts: boolean }

const LOSSES: readonly Loss[] = [
  { key: 'a', lost: 'input', hostRestarts: false },
  { key: 'b', lost: 'ack', hostRestarts: false },
  { key: 'c', lost: 'input', hostRestarts: true },
  { key: 'd', lost: 'ack', hostRestarts: true }
]

function ordersOf<T>(items: readonly T[]): T[][] {
  return items.length === 0
    ? [[]]
    : items.flatMap((first) =>
        ordersOf(items.filter((item) => item !== first)).map((rest) => [first, ...rest])
      )
}

/** Writes each sequence to the shell once per ledger and acks it, as the real host does. */
function installInputHost() {
  const host: { shell: string; ledger: number; appliedSeq: number; losing: Loss['lost'] | null } = {
    shell: '',
    ledger: 1,
    appliedSeq: 0,
    losing: null
  }
  subscriptionSendBinary.mockImplementation((bytes: Uint8Array) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode !== TerminalStreamOpcode.Input || host.losing === 'input') {
      return
    }
    if (frame.seq > host.appliedSeq) {
      host.appliedSeq = frame.seq
      host.shell += decodeTerminalStreamText(frame.payload)
    }
    if (host.losing !== 'ack') {
      // An accepted write only settles on an ack that follows its send, as every real one does.
      queueMicrotask(() => emitInputAck(frame.streamId, frame.seq))
    }
  })
  return host
}

/** Captures the pane as a drop does; the returned call is the end of its upload. */
function dropOnto(transport: PtyTransport, waitsForReconnect = true) {
  const pane = { id: 1, leafId: 'pane:1' }
  const dropTarget = captureTerminalDropTarget(pane, transport)
  return () =>
    writeTerminalDropPathsToCapturedTarget({
      dropTarget,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer only lists the manager's panes.
      manager: { getPanes: () => [pane] } as never,
      paneTransports: new Map([[pane.id, transport]]),
      paths: ['/drops/a.txt', '/drops/b.txt'],
      targetShell: 'posix',
      waitsForReconnect
    })
}

describe('remote pane input across a silent outage', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
  })

  it('replays WSL input only after its parent proves host continuity', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { replaceRuntimeEnvironmentRevisions: publish } =
      await import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
    const { retryAllRemoteRuntimePtyRecoveriesNow } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    publish([host])
    const { transport } = await connectPane(
      { inputAck: 1 },
      { environmentId: 'relayed-wsl:server:wsl%3AUbuntu' }
    )
    transport.sendInput('private', 'driving')
    const next = [{ ...host, pairingRevision: 8 }]
    publish(next, { retired: [], sameHost: [], pending: [{ id: 'server', fromRevision: 7 }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(subscribeFrameCount()).toBe(1)
    publish(next, { retired: [], sameHost: [{ id: 'server', fromRevision: 7, toRevision: 8 }] })
    retryAllRemoteRuntimePtyRecoveriesNow()
    await reconnect({ inputAck: 1 }, 2)
    await vi.waitFor(() => expect(sentInputs(2).map((input) => input.text)).toEqual(['private']))
  })

  it('drops unacknowledged input instead of replaying it into a restarted host runtime', async () => {
    const { transport } = await connectPane({ inputAck: 1 })
    // Applied by the old runtime, but its ack died with the link.
    transport.sendInput('make deploy\r', 'driving')
    await vi.waitFor(() => expect(sentInputs()).toHaveLength(1))

    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(runtimeSubscribe).toHaveBeenCalledTimes(2))
    // Same handle and PTY, but the runtime restarted, so its dedupe ledger is new.
    await reconnect({ inputAck: 1 }, 2, 'ledger-after-restart')
    transport.sendInput('ls\r', 'driving')

    await vi.waitFor(() => expect(sentInputs(2).map((input) => input.text)).toEqual(['ls\r']))
    transport.destroy?.()
  })

  it('keeps typing batched just before a paste when that paste is given up', async () => {
    vi.useFakeTimers()
    try {
      const { transport } = await connectPane({ inputAck: 1 })
      // Typed and pasted inside one input debounce, while the link silently stops delivering.
      transport.sendInput('echo retained ', 'driving')
      const paste = pasteChunk(transport, '\x1b[200~rm -rf build\r')
      await vi.advanceTimersByTimeAsync(20)
      await vi.advanceTimersByTimeAsync(TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS + 1_000)
      await expect(paste).resolves.toEqual({ timedOut: true })
      expect(subscribeFrameCount()).toBeGreaterThan(1)

      const reattach = subscribeFrameCount()
      attachStream(latestSubscribePayload().streamId, { inputAck: 1 })
      await vi.advanceTimersByTimeAsync(50)

      expect(sentInputs(reattach).map((input) => input.text)).toEqual(['echo retained ', ''])
      transport.destroy?.()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pastes dropped paths once when their upload ends while the pane reconnects', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const { transport } = await connectPane({ inputAck: 1 })
    const uploadEnded = dropOnto(transport)
    subscriptionCallbacks?.onClose?.()
    expect(transport.isConnected()).toBe(false)
    const written = uploadEnded()
    // Longer than any single retry delay so far; the host is back only now.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sentText()).toBe('')

    const host = installInputHost()
    attachStream(latestSubscribePayload().streamId, { inputAck: 1 })
    await vi.advanceTimersByTimeAsync(100)
    await expect(written).resolves.toMatchObject({ writtenIndices: [0, 1] })
    expect(host.shell).toBe('/drops/a.txt /drops/b.txt ')
  })

  it('withdraws a dropped path held for a reconnect once the user types', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const { transport } = await connectPane({ inputAck: 1 })
    const uploadEnded = dropOnto(transport)
    subscriptionCallbacks?.onClose?.()
    const written = uploadEnded()
    await vi.advanceTimersByTimeAsync(3_000)
    transport.sendInput('ls\r', 'driving')
    const host = installInputHost()
    attachStream(latestSubscribePayload().streamId, { inputAck: 1 })
    await vi.advanceTimersByTimeAsync(100)
    expect(host.shell).toBe('ls\r')
    await expect(written).resolves.toMatchObject({
      writtenIndices: [],
      failureReason: 'target-stale'
    })
  })

  it.each([
    {
      uploaded: true,
      shell: '\x1bls',
      outcome: { writtenIndices: [], failureReason: 'target-stale' }
    },
    {
      uploaded: false,
      shell: '\x1b/drops/a.txt ls/drops/b.txt ',
      outcome: { writtenIndices: [0, 1] }
    }
  ])(
    'never loses a dropped path behind an unconfirmed write once the user types (uploaded: $uploaded)',
    async ({ uploaded, shell, outcome }) => {
      const { transport } = await connectPane({ inputAck: 1 })
      const drop = dropOnto(transport, uploaded)
      subscriptionCallbacks?.onClose?.()
      const escape = transport.sendInputAccepted?.('\x1b', 'driving')
      const host = installInputHost()
      host.losing = 'ack'
      await reconnect({ inputAck: 1 }, 2)
      await vi.waitFor(() => expect(host.shell).toBe('\x1b'))
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      const written = drop()
      // The write is queued a microtask after the drop.
      await Promise.resolve()
      transport.sendInput('ls', 'driving')
      host.losing = null
      emitInputAck(latestSubscribePayload().streamId, host.appliedSeq)
      await expect(escape).resolves.toBe(true)
      await expect(written).resolves.toMatchObject(outcome)
      await vi.waitFor(() => expect(host.shell).toBe(shell))
    }
  )

  it('refuses a drop without an upload while disconnected, as it has no Copy paths fallback', async () => {
    const { transport } = await connectPane({ inputAck: 1 })
    const drop = dropOnto(transport, false)
    subscriptionCallbacks?.onClose?.()
    await expect(drop()).resolves.toMatchObject({
      writtenIndices: [],
      targetCurrent: false,
      failureReason: 'target-stale'
    })
    const host = installInputHost()
    await reconnect({ inputAck: 1 }, 2)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    expect(host.shell).toBe('')
  })

  it('pastes dropped paths while a reattached pane still waits for its snapshot', async () => {
    const { transport } = await connectPane({ inputAck: 1 })
    const uploadEnded = dropOnto(transport)
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(subscribeFrameCount()).toBe(2))
    const host = installInputHost()
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: {
        type: 'subscribed',
        streamId: latestSubscribePayload().streamId,
        capabilities: { inputAck: 1 },
        inputLedgerId: 'ledger-1'
      }
    })
    await vi.waitFor(() => expect(transport.takesInput?.()).toBe(true))
    expect(transport.isConnected()).toBe(false)
    await expect(uploadEnded()).resolves.toMatchObject({ writtenIndices: [0, 1] })
    expect(host.shell).toBe('/drops/a.txt /drops/b.txt ')
  })

  it('never pastes dropped paths late, after the outage outlasted the write', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const { transport } = await connectPane({ inputAck: 1 })
    const uploadEnded = dropOnto(transport)
    subscriptionCallbacks?.onClose?.()
    const written = uploadEnded()
    await vi.advanceTimersByTimeAsync(31_000)
    await expect(written).resolves.toMatchObject({
      writtenIndices: [],
      failureReason: 'target-stale'
    })
    const host = installInputHost()
    attachStream(latestSubscribePayload().streamId, { inputAck: 1 })
    await vi.advanceTimersByTimeAsync(100)
    expect(transport.isConnected()).toBe(true)
    expect(host.shell).toBe('')
  })

  it('never pastes dropped paths into the terminal that replaced theirs', async () => {
    const { transport } = await connectPane({ inputAck: 1 })
    const uploadEnded = dropOnto(transport)
    resolvedPaneHandle = 'terminal-2'
    subscriptionCallbacks?.onClose?.()
    const written = uploadEnded()
    const host = installInputHost()
    await reconnect({ inputAck: 1 }, 2)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    expect(transport.getPtyId()).toBe('remote:env-1@@terminal-2')
    await expect(written).resolves.toMatchObject({ writtenIndices: [] })
    await expect(uploadEnded()).resolves.toMatchObject({ failureReason: 'target-stale' })
    expect(host.shell).toBe('')
  })

  it('cancels a bracketed paste whose opener ack was lost, without sending the multiline body', async () => {
    const { transport } = await connectPane({ inputAck: 1 })
    const body = 'echo first\necho second\n'
    const pasted = executeTerminalPastePlan(chunkedPastePlan(body), {
      pasteText: () => {},
      writePty: (data, signal) => writeTerminalPastePtyInput(transport, data, 'driving', signal)
    })
    await vi.waitFor(() => expect(sentText()).toBe('\x1b[200~'))
    // The opener's delivery-unknown ack dies with the connection; the host answers the resend as unknown.
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(runtimeSubscribe).toHaveBeenCalledTimes(2))
    await reconnect({ inputAck: 1 }, 2)
    await vi.waitFor(() => expect(sentInputs(2)).toHaveLength(1))
    emitInputAck(latestSubscribePayload().streamId, sentInputs(2)[0].seq, Uint8Array.of(1))

    await expect(pasted).resolves.toMatchObject({ status: 'cancelled' })
    expect(sentText()).not.toContain('echo first')
    transport.destroy?.()
  })

  it('closes an interrupted bracketed paste before later typing, even after a long hold', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { transport, streamId } = await connectPane({ inputAck: 1 })
    const body = 'x'.repeat(40 * 1024)
    const pasted = executeTerminalPastePlan(chunkedPastePlan(body), {
      pasteText: () => {},
      writePty: (data, signal) => writeTerminalPastePtyInput(transport, data, 'driving', signal),
      isHoldingInput: () => transport.isHoldingInput?.() === true
    })
    await vi.waitFor(() => expect(sentText()).toBe(BRACKETED_PASTE_START))
    emitInputAck(streamId, sentInputs()[0].seq)
    await vi.waitFor(() => expect(sentInputs()).toHaveLength(2))
    emitInputAck(streamId, sentInputs()[1].seq)
    subscriptionCallbacks?.onClose?.()

    await vi.advanceTimersByTimeAsync(TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS + 1_000)
    await expect(pasted).resolves.toMatchObject({
      status: 'cancelled',
      reason: 'target-disconnected'
    })
    expect(transport.sendInput('ls\r', 'driving')).toBe(true)

    const reattach = subscribeFrameCount()
    attachStream(latestSubscribePayload().streamId, { inputAck: 1 })
    await vi.waitFor(() => expect(sentInputs(reattach)).toHaveLength(1))
    expect(sentInputs(reattach)[0].text).toBe(BRACKETED_PASTE_END)
    emitInputAck(latestSubscribePayload().streamId, sentInputs(reattach)[0].seq)
    await vi.waitFor(() =>
      expect(sentInputs(reattach).map((input) => input.text)).toEqual([BRACKETED_PASTE_END, 'ls\r'])
    )
  })

  it.each([1, 2])(
    'keeps earlier typing and the whole draft when chunk %i of an accepted write fails to send',
    async (failingChunk) => {
      const { transport } = await connectPane({ inputAck: 1 })
      transport.sendInput('echo previous\r', 'driving')
      await vi.waitFor(() => expect(sentInputs()).toHaveLength(1))
      // A 48 KiB startup draft splits into three 16 KiB chunks.
      const draft = `${'a'.repeat(16 * 1024)}${'b'.repeat(16 * 1024)}${'c'.repeat(16 * 1024)}`
      failInputFrame(failingChunk)
      const write = transport.sendInputAccepted?.(draft, 'driving')

      await vi.waitFor(() => expect(runtimeSubscribe).toHaveBeenCalledTimes(2))
      await reconnect({ inputAck: 1 }, 2)
      await vi.waitFor(() =>
        expect(
          sentInputs(2)
            .map((input) => input.text)
            .join('')
        ).toBe(`echo previous\r${draft}`)
      )
      for (const replayed of sentInputs(2)) {
        emitInputAck(latestSubscribePayload().streamId, replayed.seq)
      }
      await expect(write).resolves.toBe(true)
      transport.destroy?.()
    }
  )

  it.each(['detach', 'disconnect', 'destroy'] as const)(
    'delivers each key once or reports it dropped in any order of losses, and keeps no timer after %s',
    async (leave) => {
      vi.useFakeTimers()
      onTestFinished(() => {
        vi.useRealTimers()
      })
      for (const losses of ordersOf(LOSSES)) {
        resetRemoteRuntimeTransport()
        const host = installInputHost()
        const reportDropped = vi.fn()
        const { transport } = await connectPane(
          { inputAck: 1 },
          { onTypingDiscardedAtReplacement: reportDropped }
        )
        for (const [index, loss] of losses.entries()) {
          host.losing = loss.lost
          transport.sendInput(loss.key, 'driving')
          await vi.advanceTimersByTimeAsync(20)
          subscriptionCallbacks?.onClose?.()
          host.losing = null
          if (loss.hostRestarts) {
            host.ledger += 1
            host.appliedSeq = 0
          }
          await vi.advanceTimersByTimeAsync(1_000)
          await reconnect({ inputAck: 1 }, index + 2, `ledger-${host.ledger}`)
          await vi.advanceTimersByTimeAsync(20)
        }
        host.losing = 'ack'
        // The first key goes out at once; leaving flushes the second.
        transport.sendInput('x', 'driving')
        transport.sendInput('y', 'driving')
        transport[leave]?.()

        const typed = losses.map((loss) => loss.key).join('')
        // Only `c` is missing: it never arrived, and a restarted host must not get a replay.
        expect(host.shell).toBe(`${typed.replace('c', '')}xy`)
        expect(reportDropped).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(vi.getTimerCount()).toBe(0)
      }
    }
  )
})
