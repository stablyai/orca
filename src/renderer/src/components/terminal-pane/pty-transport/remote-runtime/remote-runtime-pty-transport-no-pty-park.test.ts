import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import {
  installNoPtyHost,
  openMirroredPane,
  settle,
  warmTransportImport
} from '../remote/remote-runtime-no-pty-host-fixture'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from './recovery/remote-runtime-pty-recovery-limits'
import { TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR } from '../../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { PtyTransport, PtyTransportRecoveryState } from '../pty-transport-types'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'
const { runtimeCall, subscriptionSendBinary, emitSnapshot, resetRemoteRuntimeTransport } =
  createRemoteRuntimeTransportMocks({
    getCallbacks: () => subscriptionCallbacks,
    setCallbacks: (callbacks) => {
      subscriptionCallbacks = callbacks
    },
    getResolvedPaneHandle: () => resolvedPaneHandle,
    setResolvedPaneHandle: (handle) => {
      resolvedPaneHandle = handle
    }
  })

let fake: ReturnType<typeof installNoPtyHost>

type Pane = { transport: PtyTransport; states: PtyTransportRecoveryState[] }

async function openPane(): Promise<Pane> {
  const pane = await openMirroredPane()
  onTestFinished(() => pane.transport.destroy?.())
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  return pane
}

/** An input RPC sent while the pane was healthy, answered later with the given error. */
async function sendThatFailsLater(pane: Pane): Promise<(message: string) => void> {
  let fail: (error: Error) => void = () => {}
  fake.host.answerSend = () =>
    new Promise((_, reject) => {
      fail = reject
    })
  void pane.transport.sendInputAccepted?.('x', 'driving')
  await settle()
  expect(runtimeCall.mock.calls.some(([request]) => request.method === 'terminal.send')).toBe(true)
  return (message) => fail(new Error(message))
}

/** The link drops and the host's terminal has lost its PTY: two refusals park the pane. */
async function park(pane: Pane): Promise<void> {
  fake.host.pty = false
  subscriptionCallbacks?.onClose?.()
  await settle(1_000)
  expect(pane.transport.getRecoveryState?.()).toMatchObject({
    phase: 'recovering',
    waiting: true,
    waitReason: 'no-pty'
  })
}

async function latch(pane: Pane): Promise<void> {
  await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
  expect(pane.transport.getRecoveryState?.()).toMatchObject({
    phase: 'disconnected',
    waitReason: 'no-pty'
  })
}

async function retryAll(): Promise<number> {
  const { retryAllRemoteRuntimePtyRecoveriesNow } =
    await import('./recovery/remote-runtime-pty-recovery-state')
  return retryAllRemoteRuntimePtyRecoveriesNow()
}

const recoveryState = (pane: Pane): PtyTransportRecoveryState => pane.transport.getRecoveryState!()

describe('a pane whose host terminal has no PTY parks instead of retrying', () => {
  beforeAll(warmTransportImport, 120_000)

  beforeEach(() => {
    resetRemoteRuntimeTransport()
    fake = installNoPtyHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
  })

  it('parks on the second refusal in one state that already names the missing terminal', async () => {
    const pane = await openPane()
    await park(pane)
    expect(pane.states.at(-1)).toEqual({
      phase: 'recovering',
      epoch: recoveryState(pane).epoch,
      attempt: recoveryState(pane).attempt,
      waiting: true,
      waitReason: 'no-pty'
    })
    expect(pane.states.filter((state) => state.waiting && !state.waitReason)).toEqual([])
  })

  it('parks after one refusal when the host then holds the surface pending a full window', async () => {
    const pane = await openPane()
    fake.host.pty = false
    fake.host.holdRefusals = true
    subscriptionCallbacks?.onClose?.()
    await settle()
    fake.host.surface = 'pending'
    fake.refuseHeld()
    fake.host.holdRefusals = false
    await settle(20_000)
    expect(recoveryState(pane)).toMatchObject({ waiting: true, waitReason: 'no-pty' })

    const subscribes = fake.subscribes().length
    fake.host.surface = 'ready'
    await fake.publish()
    expect(fake.subscribes().length).toBe(subscribes + 1)
  })

  describe('while parked', () => {
    it('runs one check on a pending-then-ready publish, and its first state is a check', async () => {
      const pane = await openPane()
      await park(pane)
      fake.host.holdRefusals = true
      const seen = pane.states.length
      const subscribes = fake.subscribes().length
      fake.host.surface = 'pending'
      await fake.publish()
      fake.host.surface = 'ready'
      await fake.publish()

      expect(fake.subscribes().length).toBe(subscribes + 1)
      expect(pane.states.slice(seen)).toEqual([
        expect.objectContaining({ phase: 'recovering', retryFrom: 'no-pty' })
      ])
      expect(pane.states[seen]).not.toHaveProperty('waiting')
      expect(pane.states[seen]).not.toHaveProperty('waitReason')

      fake.refuseHeld()
      await settle()
      expect(recoveryState(pane)).toMatchObject({ waiting: true, waitReason: 'no-pty' })
      const work = fake.workSent()
      await settle(30_000)
      expect(fake.workSent()).toBe(work)
    })

    it('drops the parked card on the next state when the host publishes a replacement', async () => {
      const pane = await openPane()
      await park(pane)
      const seen = pane.states.length
      fake.host.handle = 'terminal-2'
      fake.host.pty = true
      await fake.publish()

      expect(pane.states[seen]).toMatchObject({ phase: 'recovering' })
      expect(pane.states[seen]).not.toHaveProperty('waiting')
      expect(pane.states[seen]).not.toHaveProperty('waitReason')
      expect(fake.subscribes().at(-1)).toBe('terminal-2')
      expect(await retryAll()).toBe(0)
    })

    it('keeps the park and arms no retry when a late input RPC also finds no PTY', async () => {
      const pane = await openPane()
      const failSend = await sendThatFailsLater(pane)
      await park(pane)
      const { epoch } = recoveryState(pane)
      const work = fake.workSent()
      failSend('no_connected_pty')
      await settle(30_000)

      expect(recoveryState(pane)).toMatchObject({ epoch, waiting: true, waitReason: 'no-pty' })
      expect(fake.workSent()).toBe(work)
    })
  })

  describe('another failure while parked owns the pane', () => {
    it('a stale handle re-resolves instead of stranding the pane', async () => {
      const pane = await openPane()
      const failSend = await sendThatFailsLater(pane)
      await park(pane)
      const work = fake.workSent()
      failSend('terminal_handle_stale')
      await settle()
      expect(recoveryState(pane)).not.toHaveProperty('waitReason')
      await settle(1_000)
      expect(fake.workSent()).toBeGreaterThan(work)

      await settle(16_000)
      expect(recoveryState(pane)).toMatchObject({ waiting: true })
      expect(recoveryState(pane)).not.toHaveProperty('waitReason')
      expect(await retryAll()).toBe(1)
    })

    it('an overloaded host backs off, and its next refusal parks again at once', async () => {
      const pane = await openPane()
      const failSend = await sendThatFailsLater(pane)
      await park(pane)
      failSend('Remote runtime call queue is full.')
      await settle()
      expect(recoveryState(pane)).toMatchObject({ phase: 'backoff' })
      expect(recoveryState(pane)).not.toHaveProperty('waitReason')

      await settle(2_000)
      expect(recoveryState(pane)).toMatchObject({ waiting: true, waitReason: 'no-pty' })
    })

    it('a fatal error leaves a plain revivable retry whose attempt shows its down time', async () => {
      const pane = await openPane()
      const failSend = await sendThatFailsLater(pane)
      await park(pane)
      failSend('terminal_unexpected_failure')
      await settle()
      expect(recoveryState(pane)).toMatchObject({ waiting: true })
      expect(recoveryState(pane)).not.toHaveProperty('waitReason')

      const seen = pane.states.length
      const activations = fake.activations.length
      expect(await retryAll()).toBe(1)
      await settle()
      expect(pane.states[seen]).not.toHaveProperty('retryFrom')
      expect(fake.activations.length).toBeGreaterThan(activations)
    })
  })

  describe('Reconnect on a parked pane', () => {
    it('wakes the host once per click: the first activation is the user’s, later polls are not', async () => {
      const pane = await openPane()
      await park(pane)
      fake.host.surface = 'pending'
      const { epoch } = recoveryState(pane)
      const activations = fake.activations.length

      expect(pane.transport.retryRecovery?.({ userInitiated: true })).toBe(true)
      await settle(3_000)

      expect(recoveryState(pane).epoch).toBe(epoch + 1)
      const sent = fake.activations.slice(activations)
      expect(sent.length).toBeGreaterThan(1)
      expect(sent[0]).toBe('user')
      expect(sent.slice(1).every((intent) => intent === 'automatic')).toBe(true)
    })

    it('fires the park for a caller with no options, as the WSL host return does', async () => {
      const pane = await openPane()
      await park(pane)
      fake.host.holdRefusals = true
      const { epoch } = recoveryState(pane)
      const seen = pane.states.length
      const activations = fake.activations.length

      expect(pane.transport.retryRecovery?.()).toBe(true)
      await settle()

      expect(pane.states[seen]).toMatchObject({ epoch, retryFrom: 'no-pty' })
      expect(fake.activations[activations]).toBe('automatic')
    })

    it('starts a fresh window from a latched park, as a check, and re-parks with no timer', async () => {
      const pane = await openPane()
      await park(pane)
      await latch(pane)
      fake.host.holdRefusals = true
      const { epoch } = recoveryState(pane)
      const seen = pane.states.length

      expect(pane.transport.retryRecovery?.({ userInitiated: true })).toBe(true)
      await settle()
      expect(pane.states[seen]).toMatchObject({
        phase: 'recovering',
        epoch: epoch + 1,
        retryFrom: 'no-pty'
      })

      fake.refuseHeld()
      await settle()
      expect(recoveryState(pane)).toMatchObject({ waiting: true, waitReason: 'no-pty' })
      const work = fake.workSent()
      await settle(30_000)
      expect(fake.workSent()).toBe(work)
    })

    it('shows a capacity refusal as an outage, and the next no-PTY answer parks at once', async () => {
      const pane = await openPane()
      await park(pane)
      const answer = subscriptionSendBinary.getMockImplementation()!
      let limited = false
      subscriptionSendBinary.mockImplementation((bytes: Uint8Array<ArrayBufferLike>) => {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.opcode !== TerminalStreamOpcode.Subscribe || limited) {
          answer(bytes)
          return
        }
        limited = true
        const { streamId } = decodeTerminalStreamJson<{ streamId: number }>(frame.payload)!
        queueMicrotask(() => {
          subscriptionCallbacks?.onResponse({
            ok: true,
            result: { type: 'error', streamId, message: TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR }
          })
          subscriptionCallbacks?.onResponse({ ok: true, result: { type: 'end', streamId } })
        })
      })

      pane.transport.retryRecovery?.({ userInitiated: true })
      await settle()
      expect(recoveryState(pane)).toMatchObject({ phase: 'backoff' })
      expect(recoveryState(pane)).not.toHaveProperty('retryFrom')

      await settle(2_000)
      expect(recoveryState(pane)).toMatchObject({ waiting: true, waitReason: 'no-pty' })
    })

    it('treats a lost connection during the check as an outage that needs two refusals again', async () => {
      const pane = await openPane()
      await park(pane)
      fake.host.holdRefusals = true
      pane.transport.retryRecovery?.({ userInitiated: true })
      await settle()
      fake.host.holdRefusals = false
      subscriptionCallbacks?.onClose?.()
      await settle()
      expect(pane.states.some((state) => state.cause === 'connection')).toBe(true)

      await settle(100)
      expect(recoveryState(pane)).toMatchObject({ phase: 'backoff' })
      expect(recoveryState(pane)).not.toHaveProperty('waitReason')
    })
  })

  describe('after the automatic window ends', () => {
    it('opens the post-deadline probe as a check', async () => {
      const pane = await openPane()
      await park(pane)
      await latch(pane)
      fake.host.holdRefusals = true
      const { epoch } = recoveryState(pane)
      const seen = pane.states.length
      fake.host.incarnationId = 'inc-2'
      await fake.publish()

      expect(pane.states[seen]).toMatchObject({
        phase: 'recovering',
        epoch: epoch + 1,
        retryFrom: 'no-pty'
      })
    })

    it('a refused probe re-parks on the incarnation it probed', async () => {
      const pane = await openPane()
      await park(pane)
      await latch(pane)
      fake.host.holdRefusals = true
      const subscribes = fake.subscribes().length
      const activations = fake.activations.length
      fake.host.incarnationId = 'inc-2'
      await fake.publish()
      expect(fake.subscribes().length).toBe(subscribes + 1)
      expect(fake.activations.length).toBe(activations)

      fake.refuseHeld()
      await settle()
      expect(recoveryState(pane)).toMatchObject({ waitReason: 'no-pty' })
      const work = fake.workSent()
      await fake.publish()
      expect(fake.workSent()).toBe(work)
    })

    it('keeps a check cut off by the deadline parked, and finishes it once on the next publish', async () => {
      const pane = await openPane()
      await park(pane)
      await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS - 10_000)
      fake.host.surface = 'pending'
      pane.transport.retryRecovery?.()
      await settle(20_000)

      expect(pane.states.filter((state) => state.phase === 'disconnected')).not.toEqual([])
      expect(
        pane.states.filter((state) => state.phase === 'disconnected' && !state.waitReason)
      ).toEqual([])
      expect(recoveryState(pane)).toMatchObject({ phase: 'disconnected', waitReason: 'no-pty' })

      fake.host.surface = 'ready'
      fake.host.holdRefusals = true
      const subscribes = fake.subscribes().length
      await fake.publish()
      expect(fake.subscribes().length).toBe(subscribes + 1)
      fake.refuseHeld()
      await settle()
      await fake.publish()
      expect(fake.subscribes().length).toBe(subscribes + 1)
    })

    it('does not reopen the window when a late input RPC finds no PTY', async () => {
      const pane = await openPane()
      const failSend = await sendThatFailsLater(pane)
      fake.host.pty = false
      fake.host.failInventory = 'remote_runtime_unavailable'
      subscriptionCallbacks?.onClose?.()
      await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000)
      expect(recoveryState(pane)).toMatchObject({ phase: 'disconnected' })
      const { epoch } = recoveryState(pane)

      failSend('no_connected_pty')
      await settle()
      expect(recoveryState(pane)).toMatchObject({ phase: 'disconnected', epoch })
    })
  })
})
