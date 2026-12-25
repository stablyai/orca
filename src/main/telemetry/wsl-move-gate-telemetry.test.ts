import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  wslMoveHostHealthSchema,
  wslMoveSchema
} from '../../shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import type { WslMoveDriverDeps } from '../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { track } from './client'
import { createWslMovedHostHealthObserver } from './wsl-move-host-health-telemetry'
import { runTrackedWslMove } from './wsl-move-telemetry'

vi.mock('./client', () => ({ track: vi.fn(() => true), isTelemetryEnabled: () => true }))

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = Date.parse('2026-12-07T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

function rows(event: string): unknown[] {
  return vi
    .mocked(track)
    .mock.calls.filter(([name]) => name === event)
    .map(([, props]) => props)
}

afterEach(() => {
  vi.mocked(track).mockClear()
})

describe('wsl_move initiator', () => {
  it('tags every row, progress event and the driver deps, so the journal keeps it for the undo', async () => {
    const progress = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tracker reads only now and progress.
    const deps = { now: () => new Date(NOW), progress } as unknown as WslMoveDriverDeps
    const seen: (string | undefined)[] = []
    await runTrackedWslMove(deps, 'auto', async (tracked) => {
      seen.push(tracked.initiator)
      tracked.progress({ distro: 'Ubuntu', step: 'preparing' })
      return { outcome: 'moved', migrationId: 'm1', phase: 'retained', reloadRequired: true }
    })
    expect(seen).toEqual(['auto'])
    // The window keeps Orca's own move out of the move dialog by this tag.
    expect(progress).toHaveBeenCalledWith({
      distro: 'Ubuntu',
      step: 'preparing',
      initiator: 'auto'
    })
    const sent = rows('wsl_move')
    expect(sent).toEqual([
      expect.objectContaining({ outcome: 'started', initiator: 'auto' }),
      expect.objectContaining({ outcome: 'finished', initiator: 'auto' })
    ])
    for (const row of sent) {
      expect(wslMoveSchema.parse(row)).toEqual(row)
    }
  })
})

describe('wsl_move chats paused without proof', () => {
  it('counts each chat once on the final row', async () => {
    const sleepWorkspaces = vi.fn(async () => ({
      failedWorktreeIds: [],
      unprovenChatIds: ['chat-a']
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tracker reads only these.
    const deps = {
      now: () => new Date(NOW),
      progress: () => {},
      quiesce: { sleepWorkspaces }
    } as unknown as WslMoveDriverDeps
    await runTrackedWslMove(deps, 'user', async (tracked) => {
      await tracked.quiesce.sleepWorkspaces(['w1'], ['w2'])
      await tracked.quiesce.sleepWorkspaces([], [])
      return { outcome: 'moved', migrationId: 'm1', phase: 'retained', reloadRequired: true }
    })
    expect(sleepWorkspaces).toHaveBeenNthCalledWith(1, ['w1'], ['w2'])
    const [started, finished] = rows('wsl_move')
    expect(started).not.toHaveProperty('unproven_chats_bucket')
    expect(finished).toMatchObject({ outcome: 'finished', unproven_chats_bucket: '1' })
    expect(wslMoveSchema.parse(finished)).toEqual(finished)
    expect(JSON.stringify(finished)).not.toContain('chat-a')

    const crashed = runTrackedWslMove(deps, 'user', async (tracked) => {
      await tracked.quiesce.sleepWorkspaces(['w1'], [])
      throw new Error('crashed')
    })
    await expect(crashed).rejects.toThrow('crashed')
    expect(rows('wsl_move').at(-1)).toMatchObject({ outcome: 'reset', unproven_chats_bucket: '1' })
  })
})

describe('wsl_move_host_health', () => {
  it("reports a moved host's first connect and failure within a week, once each per move", () => {
    const statuses: { distro: string; state: 'ready' | 'failed' | 'connecting' }[] = []
    const moves = new Map([
      ['ubuntu', { migrationId: 'm1', startedAt: ago(2 * HOUR), initiator: 'auto' as const }],
      ['debian', { migrationId: 'm2', startedAt: ago(8 * DAY), initiator: 'user' as const }]
    ])
    const latestMove = vi.fn((distro: string) => moves.get(distro.toLowerCase()))
    const sent: Record<string, unknown>[] = []
    const observe = createWslMovedHostHealthObserver({
      statuses: () => statuses,
      latestMove,
      now: () => NOW,
      enabled: () => true,
      track: (props) => sent.push(props)
    })
    const set = (...next: typeof statuses): void => {
      statuses.splice(0, statuses.length, ...next)
      observe()
    }
    set({ distro: 'Ubuntu', state: 'failed' }, { distro: 'Debian', state: 'failed' })
    set({ distro: 'Ubuntu', state: 'failed' }, { distro: 'Debian', state: 'failed' })
    set({ distro: 'Ubuntu', state: 'connecting' }, { distro: 'Debian', state: 'ready' })
    set({ distro: 'Ubuntu', state: 'failed' }, { distro: 'Debian', state: 'ready' })
    set({ distro: 'Ubuntu', state: 'ready' }, { distro: 'Debian', state: 'ready' })
    // Debian's move is older than the window; a repeat of the same state reads nothing.
    expect(sent).toEqual([
      { outcome: 'failed', since_move_bucket: '1h_24h', initiator: 'auto' },
      { outcome: 'connected', since_move_bucket: '1h_24h', initiator: 'auto' }
    ])
    expect(latestMove).toHaveBeenCalledTimes(5)
    for (const row of sent) {
      expect(wslMoveHostHealthSchema.parse(row)).toEqual(row)
    }
    expect(wslMoveHostHealthSchema.safeParse({ ...sent[0], distro: 'Ubuntu' }).success).toBe(false)
  })
})
