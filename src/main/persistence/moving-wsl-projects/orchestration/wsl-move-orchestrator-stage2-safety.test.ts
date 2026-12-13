// Stage 2's own moves sleep the user's terminals: they wait for the user to be away, spend an
// attempt only when they paused terminals, and stop for good after a few or on a duplicate path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'
import { WSL_MOVE_ORCHESTRATOR_BACKOFF_MS } from './wsl-move-orchestrator-transitions'

const DAY = 24 * 60 * 60_000
const pauseFailed = { outcome: 'refused', code: 'wsl_move_pause_failed', paused: true } as const

describe("Stage 2's own moves", () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator

  const record = (overrides: Partial<WslMoveOrchestratorRecord>): WslMoveOrchestratorRecord => ({
    distro: 'Ubuntu',
    state: { kind: 'pending' },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    ...overrides
  })
  const restartAs = (appVersion: string, kept = orchestrator.list()[0]) => {
    orchestrator.dispose()
    ports.appVersion = appVersion
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
  }

  beforeEach(() => {
    away = false
    ports = fakePorts({ presence: vi.fn(() => (away ? 'away' : 'active')) })
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it('never touch the host or spend an attempt while the user is at the computer', async () => {
    for (const wake of ['connect', 'project-opened', 'startup'] as const) {
      await orchestrator.trigger('Ubuntu', wake)
    }
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
    expect(orchestrator.list()[0]?.attempts ?? 0).toBe(0)
    // Once the user steps away, the next check moves it, without any new wake.
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it('report a wait for the user at most once a day per distro', async () => {
    await orchestrator.trigger('Ubuntu', 'project-opened')
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    const waits = () =>
      vi.mocked(ports.track).mock.calls.filter(([, , , event]) => event?.kind === 'away-wait')
    expect(waits()).toHaveLength(1)
    expect(waits()[0]?.[3]).toEqual({ kind: 'away-wait', presence: 'active' })
    await ports.advance(DAY)
    expect(waits()).toHaveLength(2)
  })

  it('keep checking for the user to step away through other changes to the record', async () => {
    restartAs(
      '1.0.0',
      record({ notice: { kind: 'needs-attention', reason: 'attempts-exhausted' } })
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    // Dismissing an earlier notice stores the record, which re-arms its state timer.
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('move the new projects of a distro moved before once the user steps away', async () => {
    restartAs('1.0.0', record({ state: { kind: 'done', migrationId: 'm0' } }))
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(ports.preview).not.toHaveBeenCalled()
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(1)
    // Done again: nothing waits for the user any more, so no re-check stays armed.
    vi.mocked(ports.preview).mockClear()
    await ports.advance(DAY)
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('drop a preview the user came back during, spending nothing', async () => {
    vi.mocked(ports.preview).mockImplementationOnce(async (distro) => {
      away = false
      return ready(distro)
    })
    away = true
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).not.toHaveBeenCalled()
    expect(orchestrator.list()[0]?.attempts ?? 0).toBe(0)
  })

  it('sleep nothing when the user comes back while the window gathers its panes', async () => {
    away = true
    // The port asks just before the driver claims the run, after its wait on the window.
    vi.mocked(ports.start).mockImplementationOnce(async (_distro, stillWanted) => {
      away = false
      return stillWanted() ? moved : { outcome: 'refused', code: 'wsl_move_cancelled' }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'pending' })
    expect(orchestrator.list()[0]?.attempts).toBe(0)
    // Not parked as Not now: it checks again and moves once the user steps away.
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(2)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it("leave the user's own Retry alone", async () => {
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('stop after three failures that paused terminals, and no new build tries again', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await orchestrator.trigger('Ubuntu', 'connect')
    // Each failure lands on a newer build: the count carries over all the same.
    for (const [i, delay] of WSL_MOVE_ORCHESTRATOR_BACKOFF_MS.entries()) {
      restartAs(`1.0.${i + 1}`)
      ports.clock.now += delay
      await orchestrator.trigger('Ubuntu', 'connect')
    }
    expect(ports.start).toHaveBeenCalledTimes(3)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'attempts-exhausted'
    })
    expect(orchestrator.list()[0]?.notice).toEqual({
      kind: 'needs-attention',
      reason: 'attempts-exhausted'
    })
    restartAs('2.0.0')
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(7 * DAY)
    expect(ports.start).toHaveBeenCalledTimes(3)
  })

  it('never spend an attempt on a failure that paused nothing, and keep retrying it', async () => {
    away = true
    vi.mocked(ports.preview).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_host_unavailable'
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    for (let hour = 0; hour < 7 * 24; hour++) {
      await ports.advance(60 * 60_000)
    }
    expect(vi.mocked(ports.preview).mock.calls.length).toBeGreaterThan(20)
    expect(orchestrator.list()[0]).toMatchObject({ attempts: 0, state: { kind: 'backoff' } })
  })

  it('count an export refusal from the move itself, which came after its pause', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete',
      paused: true
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'parked', reason: 'export-incomplete' },
      attempts: 1
    })
    // One try per build while attempts are left, then none.
    for (const build of ['1.0.1', '1.0.2', '1.0.3', '1.0.4']) {
      restartAs(build)
      await orchestrator.trigger('Ubuntu', 'connect')
    }
    expect(ports.start).toHaveBeenCalledTimes(3)
    expect(orchestrator.list()[0]?.attempts).toBe(3)
  })

  it('retry a host update on each new build, whatever the attempts spent', async () => {
    away = true
    restartAs(
      '2.0.0',
      record({ state: { kind: 'parked', reason: 'host-update-required' }, attempts: 3 })
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('treat an older build’s backoff past three attempts as exhausted', async () => {
    away = true
    restartAs(
      '2.0.0',
      record({ state: { kind: 'backoff', nextAttemptAt: 0, reason: 'x' }, attempts: 4 })
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.preview).not.toHaveBeenCalled()
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'parked', reason: 'attempts-exhausted' },
      notice: { kind: 'needs-attention', reason: 'attempts-exhausted' }
    })
  })

  it('park on a path the host already lists, for good, until the user retries', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValueOnce({
      outcome: 'reset',
      migrationId: 'm1',
      detail: 'orcad_migration_repository_path_conflict:/home/u/app',
      paused: true
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'parked', reason: 'path-conflict', conflictPath: '/home/u/app' },
      attempts: 0,
      notice: { kind: 'needs-attention', reason: 'path-conflict' }
    })
    // The path stays in the record, never in a telemetry row.
    for (const call of vi.mocked(ports.track).mock.calls) {
      expect(JSON.stringify(call[3] ?? null)).not.toContain('/home/u/app')
    }
    restartAs('2.0.0')
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(7 * DAY)
    expect(ports.start).toHaveBeenCalledTimes(1)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(2)
  })
})
