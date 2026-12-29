// A packaged daemon left over from before an update, kept because it was busy, is replaced once its
// terminals and agents drain, also when its old code never settled the ended agents (#57828).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../launch/daemon-bundle-staleness', () => ({
  isDaemonStaleForCurrentBundle: async () => true
}))

import { DaemonPtyIdleReplacement } from './daemon-pty-idle-replacement'
import { STALE_BUNDLE_RECHECK_MS } from './stale-bundle-recheck'

let live: { sessions: number; relays: number; running?: number; unread?: boolean }

function staleDaemon(): { replacement: DaemonPtyIdleReplacement; respawns: string[] } {
  const respawns: string[] = []
  const parts = {
    client: {
      socketPath: '/nonexistent',
      tokenPath: '/nonexistent',
      protocolVersion: 1,
      ensureConnected: async () => {},
      disconnect: () => {},
      request: async (type: string) =>
        type === 'relayList'
          ? {
              relays: Array.from({ length: live.relays }, () => ({
                attached: false,
                exit: { code: 0, signal: null },
                outputEnded: true,
                pendingCount: 0,
                nextSeq: 6,
                ackedSeq: live.unread ? 4 : 5
              }))
            }
          : {
              sessions: Array.from({ length: live.sessions }, (_, index) => ({
                sessionId: `s-${index}`,
                isAlive: true
              })),
              liveRelays: live.relays,
              runningRelays: live.running
            }
    },
    closure: { adoptionClosed: false, clientDisconnected: false },
    respawn: {
      canRespawn: true,
      releasePendingRespawnAdoptionLease: () => {},
      respawnOnce: async (_message: string, reason: string) => {
        respawns.push(reason)
      }
    },
    exits: { fanoutSyntheticExits: () => {} },
    sessions: { active: new Map() },
    runtimeDir: '/nonexistent-runtime',
    packagedAppVersion: '1.4.291'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provides every member the idle replacement reads.
  const typed = parts as unknown as ConstructorParameters<typeof DaemonPtyIdleReplacement>[0]
  return { replacement: new DaemonPtyIdleReplacement(typed), respawns }
}

beforeEach(() => {
  vi.useFakeTimers()
  live = { sessions: 1, relays: 1, running: 1 }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps re-checking a busy stale daemon and replaces it at its first idle check', async () => {
  const { replacement, respawns } = staleDaemon()
  replacement.watchStaleBundleDaemon()

  // A terminal and a kept agent: preserved, and looked at again later.
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])
  // Terminals gone, an agent still kept: the agent alone keeps it too.
  live = { sessions: 0, relays: 1, running: 1 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])

  live = { sessions: 0, relays: 0 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual(['stale_bundle'])
  replacement.stopWatching()
})

it('replaces a stale daemon whose agents ended but were never settled by its old code', async () => {
  const { replacement, respawns } = staleDaemon()
  replacement.watchStaleBundleDaemon()

  // Relays it can't say are running keep it.
  live = { sessions: 0, relays: 1 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])

  // Ended agents with output nobody collected keep it too.
  live = { sessions: 0, relays: 2, running: 0, unread: true }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])

  // Ended agents whose output is all collected no longer do: old code never drops them (#57828).
  live = { sessions: 0, relays: 2, running: 0 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual(['stale_bundle'])
  replacement.stopWatching()
})

it('keeps watching when the respawn itself left the stale daemon in place', async () => {
  const { replacement, respawns } = staleDaemon()
  live = { sessions: 0, relays: 0 }
  replacement.watchStaleBundleDaemon()

  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual(['stale_bundle', 'stale_bundle'])
  replacement.stopWatching()
})
