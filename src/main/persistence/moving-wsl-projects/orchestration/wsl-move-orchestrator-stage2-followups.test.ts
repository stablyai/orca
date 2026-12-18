// The away re-check survives timer steps that learn nothing, backs off while the distro's state
// stays unreadable, and a forever-park an older build stored from Orca's own attempts is told of
// once Stage 2 runs for the distro, never one the user's own move reached.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'
import {
  WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS,
  WslMoveOrchestratorAwayWaits
} from './wsl-move-orchestrator-away'
import {
  WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS,
  WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
} from './wsl-move-orchestrator-failures'

const MIN = 60_000

const record = (overrides: Partial<WslMoveOrchestratorRecord>): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: { kind: 'pending' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer: null,
  ...overrides
})

describe("Stage 2's away re-check and stored parks", () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator | undefined

  const startWith = (kept: WslMoveOrchestratorRecord) => {
    orchestrator?.dispose()
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
    return orchestrator
  }
  const events = (kind: string) =>
    vi.mocked(ports.track).mock.calls.filter(([, , , event]) => event?.kind === kind)

  beforeEach(() => {
    away = false
    ports = fakePorts({
      presence: vi.fn(() => (away ? 'away' : 'active')),
      isHostReady: vi.fn(() => false)
    })
    orchestrator = undefined
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator?.whenIdle()
    orchestrator?.dispose()
    vi.restoreAllMocks()
  })

  it('keeps the away re-check through a timer step that found no host up', async () => {
    const o = startWith(record({ state: { kind: 'deferred', blockers: [], rechecks: 0 } }))
    await o.trigger('Ubuntu', 'project-opened')
    // The deferred state's own timer fires first, with no host up: it learns nothing.
    await ports.advance(WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS[0])
    expect(ports.prepareHost).not.toHaveBeenCalled()
    away = true
    await ports.advance(
      WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS - WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS[0]
    )
    expect(ports.prepareHost).toHaveBeenCalledTimes(1)
  })

  it('re-checks again when the state timer due in the same tick held the step (no host up)', async () => {
    // The deferred state's next timer and the away re-check both fall due five minutes on.
    const o = startWith(record({ state: { kind: 'deferred', blockers: [], rechecks: 1 } }))
    await o.trigger('Ubuntu', 'project-opened')
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    // The state timer's step took the tick and held; the re-check found it under way.
    expect(ports.prepareHost).not.toHaveBeenCalled()
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.prepareHost).toHaveBeenCalledTimes(1)
  })

  it('re-arms nothing for a re-check still in flight when the orchestrator is disposed', async () => {
    let settle = (): void => {}
    // The wake the re-check fires is absorbed (it never takes the mark) and settles after dispose.
    const fire = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve
        })
    )
    const waits = new WslMoveOrchestratorAwayWaits(ports, fire)
    const key = wslMoveJournalKey('Ubuntu')
    waits.afterStep(key, record({}), { away: 'active' }, false)
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    waits.cancelAll()
    settle()
    await ports.advance(24 * 60 * MIN)
    expect(fire).toHaveBeenCalledTimes(1)
    expect(ports.timers.filter((timer) => !timer.cancelled)).toHaveLength(0)
  })

  it('restarts the unverified backoff once the user came back and stepped away again', async () => {
    const times: number[] = []
    vi.mocked(ports.prepareHost).mockImplementation(async () => {
      times.push(ports.clock.now)
      return 'unverifiable'
    })
    const [first, second, third] = WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
    const o = startWith(record({}))
    await o.trigger('Ubuntu', 'project-opened')
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(first)
    await ports.advance(second)
    expect(times).toHaveLength(3)
    // Back at the machine for the next re-check: it waits for them again, unread.
    away = false
    await ports.advance(third)
    expect(times).toHaveLength(3)
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(first)
    await ports.advance(second)
    const gaps = times.slice(4).map((at, i) => at - times[i + 3])
    expect(gaps).toEqual([first, second])
  })

  it('backs off a re-check that cannot tell whether the distro runs, reporting it once a day', async () => {
    const times: number[] = []
    vi.mocked(ports.prepareHost).mockImplementation(async () => {
      times.push(ports.clock.now)
      return 'unverifiable'
    })
    const o = startWith(record({}))
    await o.trigger('Ubuntu', 'project-opened')
    away = true
    for (let step = 0; step < (16 * 60) / 5; step++) {
      await ports.advance(5 * MIN)
    }
    const gaps = times.slice(1, 6).map((at, i) => at - times[i])
    const [first, second, third, last] = WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
    expect(gaps).toEqual([first, second, third, last, last])
    expect(events('host-unverified')).toHaveLength(1)
    for (let step = 0; step < 24 / 6; step++) {
      await ports.advance(6 * 60 * MIN)
    }
    expect(events('host-unverified')).toHaveLength(2)
  })

  it.each([
    ['attempts-exhausted', 3],
    ['manifest-too-large', 1],
    ['export-incomplete', 3]
  ] as const)(
    'tells once of a stored %s park when Stage 2 runs, never again once dismissed',
    async (reason, attempts) => {
      const o = startWith(record({ state: { kind: 'parked', reason }, attempts }))
      // Not on load: the policy that turns Stage 2 on may not be known yet.
      expect(o.list()[0]?.notice).toBeUndefined()
      await o.trigger('Ubuntu', 'project-opened')
      expect(o.list()[0]?.notice).toEqual({ kind: 'needs-attention', reason })
      // Raised by a step's commit, so its shown row pairs with the seen row of the dismissal.
      expect(events('notice-shown')).toHaveLength(1)
      await o.userAction('Ubuntu', 'notice-seen')
      const dismissed = o.list()[0]
      expect(dismissed?.notice).toBeUndefined()
      const again = startWith(dismissed ?? record({}))
      await again.trigger('Ubuntu', 'project-opened')
      expect(again.list()[0]?.notice).toBeUndefined()
    }
  )

  it.each<Partial<WslMoveOrchestratorRecord>>([
    { state: { kind: 'parked', reason: 'export-incomplete' }, attempts: 1 },
    { state: { kind: 'parked', reason: 'host-update-required' }, attempts: 3 },
    { state: { kind: 'parked', reason: 'declined' } },
    { state: { kind: 'parked', reason: 'manifest-too-large' }, answer: { choice: 'not-asked' } },
    { state: { kind: 'parked', reason: 'attempts-exhausted' }, attempts: 3, userAsked: true },
    // No attempt of Orca's own spent: the user's Retry (which resets attempts) parked it.
    { state: { kind: 'parked', reason: 'manifest-too-large' }, attempts: 0 },
    { state: { kind: 'parked', reason: 'path-conflict' }, attempts: 0 }
  ])(
    'tells nothing of a park a build re-arms, the user chose, or the user’s own move reached',
    async (overrides) => {
      const o = startWith(record(overrides))
      await o.trigger('Ubuntu', 'project-opened')
      expect(o.list()[0]?.notice).toBeUndefined()
    }
  )

  it('tells nothing of a stored park while Stage 2 is off', async () => {
    let stage2 = false
    ports.autoMovesBridgeProjects = () => stage2
    const o = startWith(
      record({ state: { kind: 'parked', reason: 'attempts-exhausted' }, attempts: 3 })
    )
    await o.trigger('Ubuntu', 'connect')
    await o.trigger('Ubuntu', 'project-opened')
    await ports.advance(24 * 60 * MIN)
    expect(o.list()[0]?.notice).toBeUndefined()
    stage2 = true
    await o.trigger('Ubuntu', 'project-opened')
    expect(o.list()[0]?.notice).toEqual({ kind: 'needs-attention', reason: 'attempts-exhausted' })
  })

  const pathConflict = {
    outcome: 'reset',
    migrationId: 'm1',
    detail: 'orcad_migration_repository_path_conflict:/home/u/app',
    paused: true
  } as const

  it('marks told a forever-park the user’s own move reached, so no restart reads it as Orca’s', async () => {
    vi.mocked(ports.start).mockResolvedValue(pathConflict)
    // Attempts Orca's own moves spent earlier stay on a park the user's move reaches.
    const o = startWith(record({ attempts: 2 }))
    await o.trigger('Ubuntu', 'user')
    const parked = o.list()[0]
    expect(parked).toMatchObject({ state: { reason: 'path-conflict' }, toldOf: 'path-conflict' })
    expect(parked?.notice).toBeUndefined()
    const restarted = startWith(parked ?? record({}))
    await restarted.trigger('Ubuntu', 'project-opened')
    expect(restarted.list()[0]?.notice).toBeUndefined()
  })

  it('tells nothing after a Retry parks and Orca restarts', async () => {
    const o = startWith(
      record({
        state: { kind: 'parked', reason: 'attempts-exhausted' },
        attempts: 3,
        toldOf: 'attempts-exhausted'
      })
    )
    vi.mocked(ports.start).mockResolvedValue(pathConflict)
    await o.userAction('Ubuntu', 'retry')
    await o.whenIdle()
    const parked = o.list()[0]
    expect(parked?.state).toMatchObject({ kind: 'parked', reason: 'path-conflict' })
    expect(parked?.notice).toBeUndefined()
    // The record as an older build, which marked nothing, would have stored it.
    const { toldOf: _toldOf, ...unmarked } = parked ?? record({})
    for (const kept of [parked ?? record({}), unmarked]) {
      const restarted = startWith(kept)
      await restarted.trigger('Ubuntu', 'project-opened')
      await ports.advance(24 * 60 * MIN)
      expect(restarted.list()[0]?.notice).toBeUndefined()
    }
  })

  it('forgets a dropped distro’s daily report, so a distro added back under its name reports again', async () => {
    const o = startWith(record({}))
    await o.trigger('Ubuntu', 'project-opened')
    expect(events('away-wait')).toHaveLength(1)
    vi.mocked(ports.isDistroInUse).mockReturnValue(false)
    await o.prune()
    expect(o.list()).toHaveLength(0)
    vi.mocked(ports.isDistroInUse).mockReturnValue(true)
    await o.trigger('Ubuntu', 'connect')
    expect(events('away-wait')).toHaveLength(2)
  })
})
