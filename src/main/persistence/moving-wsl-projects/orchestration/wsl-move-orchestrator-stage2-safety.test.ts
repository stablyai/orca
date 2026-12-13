// Stage 2's own moves sleep the user's terminals: they wait for the user to be away, stop for good
// after a few failures or a path the host already lists, and say what moved until it is seen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-step'
import { WSL_MOVE_ORCHESTRATOR_BACKOFF_MS } from './wsl-move-orchestrator-transitions'

const conflict = {
  outcome: 'reset' as const,
  migrationId: 'm1',
  detail: 'orcad_migration_repository_path_conflict:/home/u/app'
}

describe("Stage 2's own moves", () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator

  const restartAs = (appVersion: string, record?: WslMoveOrchestratorRecord) => {
    orchestrator.dispose()
    const kept = record ?? orchestrator.list()[0]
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
    ports = fakePorts({ userAway: vi.fn(() => away) })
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

  it("leave the user's own Retry alone", async () => {
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('stop after three failures in total, and no new build tries again', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue({ outcome: 'refused', code: 'wsl_move_pause_failed' })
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
    restartAs('2.0.0')
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(7 * 24 * 60 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(3)
  })

  it('park on a path the host already lists, for good, until the user retries', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValueOnce(conflict)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'path-conflict',
      conflictPath: '/home/u/app'
    })
    expect(orchestrator.list()[0]?.attempts).toBe(0)
    restartAs('2.0.0')
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(7 * 24 * 60 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(1)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(2)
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

  it('count an export refusal from the move itself, which came after its pause', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete'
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

  it('never retry a build-retried park once the attempts are spent', async () => {
    away = true
    for (const reason of ['export-incomplete', 'host-update-required', 'stuck'] as const) {
      restartAs('2.0.0', {
        distro: 'Ubuntu',
        state: { kind: 'parked', reason },
        attempts: 3,
        appVersion: '1.0.0',
        updatedAt: 0,
        answer: null
      })
      await orchestrator.trigger('Ubuntu', 'connect')
    }
    expect(ports.preview).not.toHaveBeenCalled()
  })
})
