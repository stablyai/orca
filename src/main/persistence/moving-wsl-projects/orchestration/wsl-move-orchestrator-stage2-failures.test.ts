// How Stage 2's own failures wait and when they tell the user: failures that paused nothing back
// off on a ladder of their own, and every park Orca's own moves never leave raises a notice.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorParkReason,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'
import {
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT,
  WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
} from './wsl-move-orchestrator-failures'
import { parkedMayStart } from './wsl-move-orchestrator-park'
import { wslMoveNeedsAttention } from './wsl-move-orchestrator-notice'

const MIN = 60_000
const DAY = 24 * 60 * MIN

const record = (overrides: Partial<WslMoveOrchestratorRecord>): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: { kind: 'pending' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer: null,
  ...overrides
})

describe("Stage 2's own failures", () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator

  const startWith = (kept: WslMoveOrchestratorRecord, appVersion = '1.0.0') => {
    orchestrator.dispose()
    ports.appVersion = appVersion
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
  }
  const startTimes = () => {
    const times: number[] = []
    vi.mocked(ports.start).mockImplementation(async () => {
      times.push(ports.clock.now)
      return failure
    })
    return times
  }
  let failure: WslMoveResult

  beforeEach(() => {
    away = true
    ports = fakePorts({ presence: vi.fn(() => (away ? 'away' : 'active')) })
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it.each<WslMoveResult>([
    { outcome: 'refused', code: 'wsl_move_host_unavailable' },
    { outcome: 'refused', code: 'wsl_move_scope_changed' },
    { outcome: 'refused', code: 'wsl_move_pause_failed', detail: 'terminals-changed' }
  ])('back off a start that paused nothing on its own ladder ($code)', async (result) => {
    failure = result
    const times = startTimes()
    await orchestrator.trigger('Ubuntu', 'connect')
    for (let step = 0; step < (15 * 60) / 5; step++) {
      await ports.advance(5 * MIN)
    }
    const gaps = times.slice(1, 6).map((at, i) => at - times[i])
    const [first, second, third, last] = WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
    expect(gaps).toEqual([first, second, third, last, last])
    expect(orchestrator.list()[0]).toMatchObject({ attempts: 0, state: { kind: 'backoff' } })
  })

  it('report the code of an error a step threw', async () => {
    const busy = Object.assign(new Error('could not read it'), { code: 'EBUSY' })
    vi.mocked(ports.preview).mockRejectedValue(busy)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.track).toHaveBeenCalledWith(
      'connect',
      expect.objectContaining({ state: expect.objectContaining({ kind: 'backoff' }) }),
      expect.objectContaining({ outcome: 'reset', errorCode: 'EBUSY' })
    )
  })

  it('report a preview that keeps failing for a day once, and again after it recovers', async () => {
    const tooLong = () =>
      vi
        .mocked(ports.track)
        .mock.calls.filter(([, , , event]) => event?.kind === 'backoff-over-a-day').length
    const failFor = async (hours: number) => {
      for (let step = 0; step < hours * 12; step++) {
        await ports.advance(5 * MIN)
      }
    }
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(23)
    expect(tooLong()).toBe(0)
    await failFor(72)
    expect(tooLong()).toBe(1)
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_nothing_new'
    })
    await failFor(7)
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(30)
    expect(tooLong()).toBe(2)
  })

  it('report a day-long backoff with its reason, not when its notice is dismissed first', async () => {
    startWith(
      record({
        state: { kind: 'backoff', nextAttemptAt: 60 * MIN, reason: 'broken', retries: 20 },
        notice: { kind: 'moved', migrationId: 'earlier' }
      })
    )
    const causes = () =>
      vi
        .mocked(ports.track)
        .mock.calls.filter(([, , , event]) => event?.kind === 'backoff-over-a-day')
        .map(([, , cause]) => cause)
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
    expect(causes()).toEqual([])
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    ports.clock.now = 60 * MIN
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(causes()).toEqual([expect.objectContaining({ outcome: 'reset', detail: 'broken' })])
  })

  it('count the waits of a start an earlier move holds up, and park it as stuck', async () => {
    failure = { outcome: 'refused', code: 'wsl_move_already_in_flight' }
    const times = startTimes()
    await orchestrator.trigger('Ubuntu', 'connect')
    for (let step = 0; step < WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT + 10; step++) {
      await ports.advance(5 * MIN)
    }
    expect(orchestrator.list()[0]?.state).toEqual({ kind: 'parked', reason: 'stuck' })
    expect(times).toHaveLength(WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT)
  })

  it('tell the user of every park that neither a new build nor a retry of its own leaves', () => {
    // Every park reason (the compiler insists), and those the user chose or a restart settles.
    const reasons = [
      'export-incomplete',
      'manifest-too-large',
      'host-update-required',
      'attempts-exhausted',
      'not-now',
      'declined',
      'removal-pending',
      'stuck',
      'finish-pending',
      'path-conflict'
    ] as const satisfies readonly WslMoveOrchestratorParkReason[]
    const everyReason: [Exclude<WslMoveOrchestratorParkReason, (typeof reasons)[number]>] extends [
      never
    ]
      ? true
      : false = true
    expect(everyReason).toBe(true)
    const notOrcas = new Set<WslMoveOrchestratorParkReason>([
      'not-now',
      'declined',
      'removal-pending',
      'finish-pending'
    ])
    const told: string[] = []
    for (const reason of reasons) {
      for (const attempts of [0, WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS]) {
        const state = { kind: 'parked' as const, reason }
        const forGood = !parkedMayStart(state, true, attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
        const notice = wslMoveNeedsAttention(record({}), record({ state, attempts }))
        expect(notice !== null, `${reason} at ${attempts}`).toBe(forGood && !notOrcas.has(reason))
        if (notice) {
          told.push(`${reason}@${attempts}`)
        }
      }
    }
    expect(told).toEqual([
      'export-incomplete@3',
      'manifest-too-large@0',
      'manifest-too-large@3',
      'attempts-exhausted@0',
      'attempts-exhausted@3',
      'path-conflict@0',
      'path-conflict@3'
    ])
  })

  it('tell the user once an export refusal spends the last attempt', async () => {
    startWith(
      record({ state: { kind: 'parked', reason: 'export-incomplete' }, attempts: 2 }),
      '2.0.0'
    )
    vi.mocked(ports.start).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete',
      paused: true
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]).toMatchObject({
      attempts: 3,
      notice: { kind: 'needs-attention', reason: 'export-incomplete' }
    })
  })

  it('tell the user when Orca’s own preview finds too much to move', async () => {
    vi.mocked(ports.preview).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_manifest_too_large'
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toEqual({
      kind: 'needs-attention',
      reason: 'manifest-too-large'
    })
  })

  it.each(['retry', 'menu move'] as const)(
    'drop the notice once the user’s own move gets through (%s)',
    async (how) => {
      startWith(
        record({
          state: { kind: 'parked', reason: 'attempts-exhausted' },
          attempts: 3,
          notice: { kind: 'needs-attention', reason: 'attempts-exhausted' }
        })
      )
      if (how === 'retry') {
        await orchestrator.userAction('Ubuntu', 'retry')
        await orchestrator.whenIdle()
      } else {
        orchestrator.userMoveCommitted('Ubuntu')
      }
      expect(orchestrator.list()[0]?.notice).toBeUndefined()
      const seen = vi
        .mocked(ports.track)
        .mock.calls.filter(([, , , event]) => event?.kind === 'notice-seen')
      expect(seen).toHaveLength(0)
    }
  )

  it('sleep nothing when the user comes back while the driver prepares, keeping re-taken automations on', async () => {
    startWith(record({ retakeAutomations: ['auto-1'] }))
    // The port's check passes; the driver asks again once prepared, right before its pause.
    vi.mocked(ports.start).mockImplementationOnce(
      async (_distro, stillWanted, _fromPreview, _initiator, prepare) => {
        expect(stillWanted()).toBe(true)
        await prepare?.()
        away = false
        return stillWanted() ? moved : { outcome: 'refused', code: 'wsl_move_cancelled' }
      }
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    const [after] = orchestrator.list()
    expect(after).toMatchObject({ state: { kind: 'pending' }, attempts: 0 })
    expect(after?.retakeAutomations).toBeUndefined()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledTimes(1)
  })

  it('ignore a notice seen for a distro it holds no record of', async () => {
    await orchestrator.userAction('Debian', 'notice-seen')
    expect(orchestrator.list()).toEqual([])
    expect(ports.saved.size).toBe(0)
    expect(ports.track).not.toHaveBeenCalled()
  })
})

describe('the re-check of a move waiting for the user to step away', () => {
  let ports: Fake
  let away: boolean
  let orchestrator: WslMoveOrchestrator

  beforeEach(() => {
    away = false
    ports = fakePorts({
      presence: vi.fn(() => (away ? 'away' : 'active')),
      isHostReady: vi.fn(() => false)
    })
    orchestrator = new WslMoveOrchestrator(ports)
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })

  it('stays armed while it cannot tell whether the distro runs', async () => {
    vi.mocked(ports.prepareHost).mockResolvedValue('unverifiable')
    await orchestrator.trigger('Ubuntu', 'project-opened')
    away = true
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    expect(ports.prepareHost).toHaveBeenCalledTimes(2)
    // A stopped distro ends it: it waits for its next wake.
    vi.mocked(ports.prepareHost).mockResolvedValue('not-running')
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await ports.advance(DAY)
    expect(ports.prepareHost).toHaveBeenCalledTimes(3)
  })

  it('leaves no mark when its wake is absorbed, so a later plain timer step stays plain', async () => {
    await orchestrator.trigger('Ubuntu', 'project-opened')
    // The user steps away and a connect wake reads the host while the re-check fires.
    away = true
    let answer: (readiness: 'not-running') => void = () => {}
    vi.mocked(ports.prepareHost).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    )
    const connect = orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    answer('not-running')
    await connect
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(ports.prepareHost).toHaveBeenCalledTimes(1)
  })
})
