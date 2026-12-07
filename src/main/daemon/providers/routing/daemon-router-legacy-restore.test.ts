import { describe, expect, it, vi } from 'vitest'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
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
    hasRestorableHistory: vi.fn(() => false),
    requestIdleRetirement: vi.fn(async () => ({ state: 'busy', liveSessions: 1 })),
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing the adapter surface the router's spawn path reads.
  return adapter as unknown as DaemonPtyAdapter & typeof adapter
}

const restore = { sessionId: 'restored', cwd: '/tmp', cols: 80, rows: 24 }

// A v71 daemon was launched with Orca's forge credentials, so it must never start a shell (#44365).
describe('a restore that lands on a legacy daemon', () => {
  it('only reattaches the session that daemon still runs', async () => {
    const current = fakeAdapter(72)
    const legacy = fakeAdapter(71, { probePtyLiveness: vi.fn(async () => true) })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })

    await expect(router.spawn(restore)).resolves.toMatchObject({ id: 'restored' })

    expect(legacy.spawn).toHaveBeenCalledWith({ ...restore, attachOnly: true })
    expect(current.spawn).not.toHaveBeenCalled()
    router.dispose()
  })

  it('recreates a session that ended after routing on the current daemon', async () => {
    const current = fakeAdapter(72)
    const legacy = fakeAdapter(71, {
      probePtyLiveness: vi.fn(async () => true),
      spawn: vi.fn(async () => {
        throw new SessionNotFoundError('restored')
      })
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })

    await expect(router.spawn(restore)).resolves.toMatchObject({ id: 'restored' })

    expect(legacy.spawn).toHaveBeenCalledWith({ ...restore, attachOnly: true })
    expect(current.spawn).toHaveBeenCalledWith(restore)
    router.dispose()
  })

  it('surfaces any other legacy failure instead of creating a shell elsewhere', async () => {
    const current = fakeAdapter(72)
    const legacy = fakeAdapter(71, {
      probePtyLiveness: vi.fn(async () => true),
      spawn: vi.fn(async () => {
        throw new Error('daemon unavailable')
      })
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })

    await expect(router.spawn(restore)).rejects.toThrow('daemon unavailable')
    expect(current.spawn).not.toHaveBeenCalled()
    router.dispose()
  })
})
