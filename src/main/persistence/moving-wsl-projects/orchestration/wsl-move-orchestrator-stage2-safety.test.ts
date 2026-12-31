// Stage 2's own moves sleep the user's terminals: they wait for the user to be away, spend an
// attempt only when they paused terminals, and stop for good after a few or on a duplicate path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import type { WslMovePresence } from './wsl-move-orchestrator-ports'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'
import { WSL_MOVE_ORCHESTRATOR_BACKOFF_MS } from './wsl-move-orchestrator-transitions'

const DAY = 24 * 60 * 60_000
const pauseFailed = { outcome: 'refused', code: 'wsl_move_pause_failed', paused: true } as const

describe("Stage 2's own moves", () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator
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

  it('wait for a relayed phone, reported the day a wait for the user was; Retry still moves', async () => {
    let presence: WslMovePresence = 'active'
    vi.mocked(ports.presence).mockImplementation(() => presence)
    await orchestrator.trigger('Ubuntu', 'connect')
    presence = 'relayed-phone'
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    const waits = vi
      .mocked(ports.track)
      .mock.calls.flatMap(([, , , event]) => (event?.kind === 'away-wait' ? [event.presence] : []))
    expect(waits).toEqual(['active', 'relayed-phone'])
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it('leave a move an interruption left in doubt to settle while a phone holds new ones', async () => {
    vi.mocked(ports.presence).mockReturnValue('relayed-phone')
    vi.mocked(ports.unsettledMove).mockReturnValue('in-doubt')
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.settleMove).toHaveBeenCalledTimes(1)
    expect(ports.start).not.toHaveBeenCalled()
  })

  it('sleep nothing when the user comes back while the window gathers its panes', async () => {
    away = true
    // The port asks just before the driver claims the run, after its wait on the window.
    vi.mocked(ports.start).mockImplementationOnce(async (_distro, stillWanted) => {
      away = false
      return (await stillWanted()) ? moved : { outcome: 'refused', code: 'wsl_move_cancelled' }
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

  it('try a distro an older build gave up once more, only while away, and never again', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await orchestrator.trigger('Ubuntu', 'connect')
    const givenUp = (): WslMoveOrchestratorRecord => ({
      ...orchestrator.list()[0],
      state: { kind: 'parked', reason: 'attempts-exhausted' },
      attempts: 3
    })
    vi.mocked(ports.start).mockClear()
    restartAs('2.0.0', { ...givenUp(), answer: { choice: 'not-asked' } })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).not.toHaveBeenCalled()
    away = false
    restartAs('2.0.0', { ...givenUp(), answer: null })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).not.toHaveBeenCalled()
    // Back before anything slept: the try is still due.
    away = true
    vi.mocked(ports.start).mockImplementationOnce(async (_distro, stillWanted) => {
      away = false
      return (await stillWanted()) ? moved : { outcome: 'refused', code: 'wsl_move_cancelled' }
    })
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(1)
    // Its one pause counts even when something merely changed, which otherwise goes on daily.
    vi.mocked(ports.start).mockResolvedValue({ ...pauseFailed, detail: 'terminals-changed' })
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(2)
    for (const build of ['2.0.0', '3.0.0']) {
      restartAs(build)
      await orchestrator.trigger('Ubuntu', 'connect')
      await ports.advance(7 * DAY)
    }
    expect(ports.start).toHaveBeenCalledTimes(2)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'attempts-exhausted'
    })
  })

  it("keep a new build's one try when the user comes back before anything slept", async () => {
    away = true
    await orchestrator.trigger('Ubuntu', 'connect')
    const parked: WslMoveOrchestratorRecord = {
      ...orchestrator.list()[0],
      state: { kind: 'parked', reason: 'host-update-required' }
    }
    vi.mocked(ports.start).mockClear()
    restartAs('2.0.0', parked)
    vi.mocked(ports.start).mockImplementationOnce(async (_distro, stillWanted) => {
      away = false
      return (await stillWanted()) ? moved : { outcome: 'refused', code: 'wsl_move_cancelled' }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual(parked.state)
    away = true
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.start).toHaveBeenCalledTimes(2)
  })

  it('go on once a day, also after a restart, while something merely changed; then stop', async () => {
    away = true
    const changed = { outcome: 'refused', code: 'wsl_move_scope_changed', paused: true } as const
    vi.mocked(ports.start).mockResolvedValue(changed)
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(2 * 60_000)
    await ports.advance(6 * 60 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(3)
    restartAs('2.0.0')
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(DAY - 1)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(3)
    vi.mocked(ports.start).mockResolvedValue({ ...pauseFailed, detail: 'terminals-changed' })
    await ports.advance(1)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(4)
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'backoff' })
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await ports.advance(DAY)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(5)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'attempts-exhausted'
    })
  })

  it.each<[string, WslMoveRefusal]>([
    ['open work', { outcome: 'refused', code: 'wsl_move_terminals_blocked', blockers: [] }],
    ['an earlier move', { outcome: 'refused', code: 'wsl_move_already_in_flight' }]
  ])('pause at most once a day after three, also with %s in the way', async (_, refusal) => {
    away = true
    const changed = { outcome: 'refused', code: 'wsl_move_scope_changed', paused: true } as const
    vi.mocked(ports.start).mockResolvedValue(changed)
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(2 * 60_000)
    await ports.advance(6 * 60 * 60_000)
    vi.mocked(ports.start).mockResolvedValue({ ...refusal, paused: true })
    await ports.advance(DAY)
    expect(ports.start).toHaveBeenCalledTimes(4)
    restartAs('2.0.0')
    await ports.advance(DAY - 1)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(4)
    // Refused before the pause: soon again.
    vi.mocked(ports.start).mockResolvedValue(refusal)
    await ports.advance(1)
    expect(ports.start).toHaveBeenCalledTimes(5)
    await ports.advance(5 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(6)
  })

  it('try a first undone pause again after 2 minutes, a later one after 6 hours', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(2 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(2)
    expect(orchestrator.list()[0]?.attempts).toBe(2)
    await ports.advance(2 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(2)
    await ports.advance(6 * 60 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(3)
  })

  it('wait only the time left when the timer of a due try fires early', async () => {
    away = true
    const { schedule } = ports
    ports.schedule = (ms, run) => schedule(ms - 1, run)
    vi.mocked(ports.start).mockResolvedValue(pauseFailed)
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(2 * 60_000 - 1)
    expect(ports.start).toHaveBeenCalledTimes(1)
    await ports.advance(1)
    expect(ports.start).toHaveBeenCalledTimes(2)
  })

  it('wait half an hour after a run that threw once it had paused: nothing proves it undone', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue({ ...pauseFailed, detail: 'threw-after-pause' })
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(2 * 60_000)
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('look again every minute while a terminal is still starting, and spend no attempt', async () => {
    away = true
    vi.mocked(ports.start).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked',
      blockers: [{ kind: 'unverifiable', ids: ['repo-1::/r'], actions: ['wait'] }]
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(60_000)
    await ports.advance(60_000)
    expect(ports.start).toHaveBeenCalledTimes(3)
    expect(orchestrator.list()[0]?.attempts).toBe(0)
  })
})
