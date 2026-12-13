// Stage 2's own moves sleep the user's terminals: they wait for the user to be away, stop for good
// after a few failures or a path the host already lists, and say what moved until it is seen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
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
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1', auto: true })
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

  it('keep their notice through later checks until the user has seen it', async () => {
    away = true
    await orchestrator.trigger('Ubuntu', 'connect')
    // Later wakes that wait on the move settling, then find nothing new, leave the notice up.
    vi.mocked(ports.preview)
      .mockResolvedValueOnce({ outcome: 'refused', code: 'wsl_move_already_in_flight' })
      .mockResolvedValueOnce({ outcome: 'refused', code: 'wsl_move_nothing_new' })
    await orchestrator.trigger('Ubuntu', 'startup')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'done', auto: true })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'done', auto: true })
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })
})
