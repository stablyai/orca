import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('an attach-only reattach in a router built by a restart', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  })
  afterEach(() => vi.restoreAllMocks())

  it('skips a legacy daemon that already accepted idle retirement and lands on the current daemon', async () => {
    let retired = false
    const decision = Promise.withResolvers<DaemonIdleRetirementResult>()
    const retirementEntered = Promise.withResolvers<void>()
    const current = fakeAdapter(PROTOCOL_VERSION)
    const legacy = fakeAdapter(CLEAN_DISCONNECT_PROTOCOL_VERSION, {
      hasRetiredForIdle: vi.fn(() => retired),
      requestIdleRetirement: vi.fn(() => {
        retirementEntered.resolve()
        return decision.promise
      }),
      spawn: async () => {
        throw new Error('retired daemon cannot spawn')
      },
      // A closing daemon cannot answer inventory, so resolving through it fails as owner-unverified.
      listProcesses: vi.fn(async () => {
        if (retired) {
          throw new Error('daemon closed')
        }
        return []
      })
    })
    const before = new DaemonPtyRouter({ current, legacy: [legacy] })
    await before.discoverLegacySessions()
    await retirementEntered.promise
    // A restart builds a new router on the same adapters before the old one detaches the daemon.
    const after = new DaemonPtyRouter({ current, legacy: [legacy] })
    before.disposeRouterOnly()
    retired = true
    decision.resolve({ state: 'retiring' })

    await expect(
      after.spawn({ sessionId: 'restored', attachOnly: true, cwd: '/tmp', cols: 80, rows: 24 })
    ).resolves.toMatchObject({ id: 'restored' })
    expect(after.getLegacyAdapters()).toEqual([])
    after.dispose()
  })
})
