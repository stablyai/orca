import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  wslMoveHostHealthSchema,
  wslMoveSchema,
  wslMoveUndoSchema
} from '../../shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import type { WslMoveDriverDeps } from '../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { track } from './client'
import { createWslMovedHostHealthObserver } from './wsl-move-host-health-telemetry'
import { runTrackedWslMove } from './wsl-move-telemetry'
import { runTrackedWslMoveUndo } from './wsl-move-undo-telemetry'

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
  it('tags every row and the driver deps, so the journal keeps it for the undo', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tracker reads only now and progress.
    const deps = { now: () => new Date(NOW), progress: () => {} } as unknown as WslMoveDriverDeps
    const seen: (string | undefined)[] = []
    await runTrackedWslMove(deps, 'auto', async (tracked) => {
      seen.push(tracked.initiator)
      return { outcome: 'moved', migrationId: 'm1', phase: 'retained', reloadRequired: true }
    })
    expect(seen).toEqual(['auto'])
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

describe('wsl_move_undo initiator and age', () => {
  it("reports the undone move's initiator and a bucketed age, never its timestamp", async () => {
    await runTrackedWslMoveUndo(
      () => 0,
      async (noteMove) => {
        noteMove({ startedAt: ago(3 * DAY), initiator: 'auto' })
        return { released: true, distro: 'Ubuntu', repoIds: ['r1'], folderWorkspaceIds: [] }
      },
      { wallNow: () => NOW }
    )
    await runTrackedWslMoveUndo(
      () => 0,
      async () => ({ released: false, reason: 'not-moved' }),
      { wallNow: () => NOW, kind: 'restore' }
    )
    const expected = {
      outcome: 'released',
      duration_bucket: 'lt_5s',
      initiator: 'auto',
      since_move_bucket: '1d_7d',
      undo_kind: 'use_here'
    }
    const [found, none] = rows('wsl_move_undo')
    expect(found).toEqual(expected)
    expect(none).toMatchObject({
      initiator: 'unknown',
      since_move_bucket: 'none',
      undo_kind: 'restore'
    })
    expect(wslMoveUndoSchema.safeParse(expected).success).toBe(true)
    expect(wslMoveUndoSchema.safeParse({ ...expected, since_move_bucket: ago(DAY) }).success).toBe(
      false
    )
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
