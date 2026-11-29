import { describe, expect, it, vi } from 'vitest'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import { DaemonPtyRouter } from './daemon-pty-router'

function fakeAdapter(protocolVersion: number, overrides: Record<string, unknown> = {}) {
  const adapter = {
    protocolVersion,
    spawn: vi.fn(async (opts: { sessionId?: string }) => ({
      id: opts.sessionId ?? 'fresh',
      exitedBeforeSpawnReply: false
    })),
    probePtyLiveness: vi.fn(async () => false),
    listProcesses: vi.fn(async () => []),
    listSessionsAndRelays: vi.fn(async () => ({ sessions: [], liveRelays: 0 })),
    hasRetiredForIdle: vi.fn(() => false),
    requestIdleRetirement: vi.fn(async (): Promise<DaemonIdleRetirementResult> => ({
      state: 'busy',
      liveSessions: 1
    })),
    releaseIdleRetirementFence: vi.fn(),
    disconnectOnly: vi.fn(async () => {}),
    dispose: vi.fn(),
    onData: vi.fn(() => () => {}),
    onBackgroundStreamEvent: vi.fn(() => () => {}),
    onWriteUnavailable: vi.fn(() => () => {}),
    onReplay: vi.fn(() => () => {}),
    onExit: vi.fn(() => () => {}),
    onDisconnected: vi.fn(() => () => {}),
    getLastAuthenticatedDaemonIdentity: vi.fn(() => null),
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing the adapter surface the router's spawn and retirement paths read.
  return adapter as unknown as DaemonPtyAdapter & typeof adapter
}

// While it decides, an old daemon refuses new work, so a probe of it fails.
const closing = async (): Promise<never> => {
  throw new Error('Terminal daemon is decommissioning')
}

function decidingLegacy() {
  const decision = Promise.withResolvers<DaemonIdleRetirementResult>()
  const state = { deciding: false, retired: false }
  const adapter = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
    hasRetiredForIdle: vi.fn(() => state.retired),
    requestIdleRetirement: vi.fn(() => {
      state.deciding = true
      return decision.promise
    }),
    pendingIdleRetirement: vi.fn(() =>
      state.deciding && !state.retired ? decision.promise : null
    ),
    probePtyLiveness: vi.fn((): Promise<boolean> =>
      state.deciding ? closing() : Promise.resolve(false)
    ),
    listProcesses: vi.fn((): Promise<never[]> => (state.deciding ? closing() : Promise.resolve([])))
  })
  const retire = (): void => {
    state.retired = true
    decision.resolve({ state: 'retiring' })
  }
  return { adapter, retire }
}

describe('an owner lookup refused by a legacy daemon deciding retirement', () => {
  it('probes again once the decision settles and lands on the current daemon; healthy spawns never wait', async () => {
    // The current daemon still owns 'cur-1', a terminal discovery left unrouted.
    const current = fakeAdapter(PROTOCOL_VERSION, {
      probePtyLiveness: vi.fn(async (id: string) => id === 'cur-1')
    })
    const { adapter: legacy, retire } = decidingLegacy()
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    await router.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))

    let settled = false
    const reattach = router
      .spawn({ sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 })
      .finally(() => (settled = true))
    // A new terminal never waits for the decision.
    await router.spawn({ sessionId: 'new-1', isNewSession: true, cwd: '/tmp', cols: 80, rows: 24 })
    expect(current.spawn).toHaveBeenCalledTimes(1)
    // Nor does a live terminal the current daemon owns.
    await router.spawn({ sessionId: 'cur-1', cwd: '/tmp', cols: 80, rows: 24 })
    expect(current.spawn).toHaveBeenCalledTimes(2)
    expect(settled).toBe(false)

    retire()
    await expect(reattach).resolves.toMatchObject({ id: 'restored' })
    expect(current.spawn).toHaveBeenCalledTimes(3)
    expect(legacy.spawn).not.toHaveBeenCalled()
    expect(router.getLegacyAdapters()).toEqual([])
    router.dispose()
  })

  it('waits in a router built by a restart while the decision is in flight', async () => {
    const current = fakeAdapter(PROTOCOL_VERSION)
    const { adapter: legacy, retire } = decidingLegacy()
    const before = new DaemonPtyRouter({ current, legacy: [legacy] })
    await before.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))
    const after = new DaemonPtyRouter({ current, legacy: [legacy] })
    before.disposeRouterOnly()

    const reattach = after.spawn({ sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 })
    await vi.waitFor(() => expect(legacy.probePtyLiveness).toHaveBeenCalledWith('restored'))
    retire()
    await expect(reattach).resolves.toMatchObject({ id: 'restored' })
    expect(current.spawn).toHaveBeenCalledTimes(1)
    expect(after.getLegacyAdapters()).toEqual([])
    after.dispose()
  })

  it('does not spawn when the router is disposed during the second probe', async () => {
    const secondProbe = Promise.withResolvers<boolean>()
    const current = fakeAdapter(PROTOCOL_VERSION)
    current.probePtyLiveness
      .mockImplementationOnce(async () => false)
      .mockImplementationOnce(() => secondProbe.promise)
    const { adapter: legacy, retire } = decidingLegacy()
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    await router.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))

    const reattach = router.spawn({ sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 })
    await vi.waitFor(() => expect(legacy.probePtyLiveness).toHaveBeenCalledWith('restored'))
    retire()
    await vi.waitFor(() => expect(current.probePtyLiveness).toHaveBeenCalledTimes(2))
    // A restart replaces this router while its second probe is outstanding.
    router.disposeRouterOnly()
    secondProbe.resolve(false)
    await expect(reattach).rejects.toBeInstanceOf(TerminalSessionOwnerUnverifiedError)
    expect(current.spawn).not.toHaveBeenCalled()
  })

  it('skips a daemon that already retired for an attach-only reattach in a router built by a restart', async () => {
    const current = fakeAdapter(PROTOCOL_VERSION)
    const { adapter: legacy, retire } = decidingLegacy()
    const before = new DaemonPtyRouter({ current, legacy: [legacy] })
    await before.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))
    const after = new DaemonPtyRouter({ current, legacy: [legacy] })
    before.disposeRouterOnly()
    retire()

    await expect(
      after.spawn({ sessionId: 'restored', attachOnly: true, cwd: '/tmp', cols: 80, rows: 24 })
    ).resolves.toMatchObject({ id: 'restored' })
    expect(current.spawn).toHaveBeenCalledTimes(1)
    after.dispose()
  })

  it('probes again without waiting when the refusing daemon already accepted retirement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const current = fakeAdapter(PROTOCOL_VERSION)
      const { adapter: legacy, retire } = decidingLegacy()
      const probe = Promise.withResolvers<boolean>()
      legacy.probePtyLiveness.mockImplementation(() => probe.promise)
      const router = new DaemonPtyRouter({ current, legacy: [legacy] })
      await router.discoverLegacySessions()
      await flushWithoutTimers()
      expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1)

      // The probe was sent while the daemon decided and fails once it has accepted and closes.
      const reattach = router.spawn({ sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 })
      await flushWithoutTimers()
      expect(legacy.probePtyLiveness).toHaveBeenCalledWith('restored')
      retire()
      probe.reject(new Error('daemon closed'))
      await flushWithoutTimers()
      await expect(reattach).resolves.toMatchObject({ id: 'restored' })
      expect(current.spawn).toHaveBeenCalledTimes(1)
      router.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails without waiting when another unverified daemon is not retiring', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const current = fakeAdapter(PROTOCOL_VERSION)
      const { adapter: deciding, retire } = decidingLegacy()
      const unreachable = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
        probePtyLiveness: vi.fn(closing),
        listProcesses: vi.fn(closing),
        listSessionsAndRelays: vi.fn(closing)
      })
      const router = new DaemonPtyRouter({ current, legacy: [deciding, unreachable] })
      await router.discoverLegacySessions()
      await flushWithoutTimers()
      expect(deciding.requestIdleRetirement).toHaveBeenCalledTimes(1)

      let outcome: unknown = 'pending'
      void router.spawn({ sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 }).catch((error) => {
        outcome = error
      })
      // Timers are frozen, so a wait on the pending decision would leave this unsettled.
      await flushWithoutTimers()
      expect(outcome).toBeInstanceOf(TerminalSessionOwnerUnverifiedError)
      expect(current.spawn).not.toHaveBeenCalled()
      retire()
      router.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

/** Settles every promise chain that does not depend on a timer. */
async function flushWithoutTimers(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
