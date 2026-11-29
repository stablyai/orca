import { describe, expect, it, vi } from 'vitest'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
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

describe('a spawn refused by a legacy daemon closing for retirement', () => {
  it('is retried once the decision settles and lands on the current daemon; healthy spawns never wait', async () => {
    const decision = Promise.withResolvers<DaemonIdleRetirementResult>()
    let deciding = false
    let retired = false
    // While it decides, the old daemon refuses new work, so a probe of it fails.
    const closing = async (): Promise<never> => {
      throw new Error('Terminal daemon is decommissioning')
    }
    // The current daemon still owns 'cur-1', a terminal discovery left unrouted.
    const current = fakeAdapter(PROTOCOL_VERSION, {
      probePtyLiveness: vi.fn(async (id: string) => id === 'cur-1')
    })
    const legacy = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
      hasRetiredForIdle: vi.fn(() => retired),
      requestIdleRetirement: vi.fn(() => {
        deciding = true
        return decision.promise
      }),
      pendingIdleRetirement: vi.fn(() => (deciding && !retired ? decision.promise : null)),
      probePtyLiveness: vi.fn((): Promise<boolean> =>
        deciding ? closing() : Promise.resolve(false)
      ),
      listProcesses: vi.fn((): Promise<never[]> => (deciding ? closing() : Promise.resolve([])))
    })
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

    retired = true
    decision.resolve({ state: 'retiring' })
    await expect(reattach).resolves.toMatchObject({ id: 'restored' })
    expect(current.spawn).toHaveBeenCalledTimes(3)
    expect(router.getLegacyAdapters()).toEqual([])
    router.dispose()
  })

  it('is retried in a router built by a restart, for an attach-only reattach too', async () => {
    const decision = Promise.withResolvers<DaemonIdleRetirementResult>()
    let deciding = false
    let retired = false
    const closing = async (): Promise<never> => {
      throw new Error('Terminal daemon is decommissioning')
    }
    const current = fakeAdapter(PROTOCOL_VERSION)
    const legacy = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
      hasRetiredForIdle: vi.fn(() => retired),
      requestIdleRetirement: vi.fn(() => {
        deciding = true
        return decision.promise
      }),
      pendingIdleRetirement: vi.fn(() => (deciding && !retired ? decision.promise : null)),
      probePtyLiveness: vi.fn((): Promise<boolean> =>
        deciding ? closing() : Promise.resolve(false)
      ),
      listProcesses: vi.fn((): Promise<never[]> => (deciding ? closing() : Promise.resolve([])))
    })
    const before = new DaemonPtyRouter({ current, legacy: [legacy] })
    await before.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))
    // A restart builds a new router on the same adapters while the decision is still in flight.
    const after = new DaemonPtyRouter({ current, legacy: [legacy] })
    before.disposeRouterOnly()

    const reattach = after.spawn({
      sessionId: 'restored',
      attachOnly: true,
      cwd: '/tmp',
      cols: 80,
      rows: 24
    })
    retired = true
    decision.resolve({ state: 'retiring' })
    await expect(reattach).resolves.toMatchObject({ id: 'restored' })
    expect(current.spawn).toHaveBeenCalledTimes(1)
    expect(after.getLegacyAdapters()).toEqual([])
    after.dispose()
  })

  it('never retries a failure from a spawn that reached a daemon, or one unrelated to retirement', async () => {
    const decision = Promise.withResolvers<DaemonIdleRetirementResult>()
    let deciding = false
    const current = fakeAdapter(PROTOCOL_VERSION, {
      spawn: vi.fn(async () => {
        throw new Error('spawn failed after reaching the daemon')
      })
    })
    const legacy = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
      requestIdleRetirement: vi.fn(() => {
        deciding = true
        return decision.promise
      }),
      pendingIdleRetirement: vi.fn(() => (deciding ? decision.promise : null))
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    const fresh = { sessionId: 'new-1', isNewSession: true, cwd: '/tmp', cols: 80, rows: 24 }
    // No retirement in flight: nothing is retried.
    await expect(router.spawn(fresh)).rejects.toThrow('spawn failed after reaching the daemon')
    expect(current.spawn).toHaveBeenCalledTimes(1)

    await router.discoverLegacySessions()
    await vi.waitFor(() => expect(legacy.requestIdleRetirement).toHaveBeenCalledTimes(1))
    // A decision is in flight, but this failure came after the spawn was sent: never sent twice.
    await expect(router.spawn(fresh)).rejects.toThrow('spawn failed after reaching the daemon')
    expect(current.spawn).toHaveBeenCalledTimes(2)
    decision.resolve({ state: 'busy', liveSessions: 0 })
    router.dispose()
  })
})
