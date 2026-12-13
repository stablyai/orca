// The away re-check survives timer steps that learn nothing, backs off while the distro's state
// stays unreadable, and a forever-park an older build stored is told of once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'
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
    ['manifest-too-large', 0],
    ['export-incomplete', 3]
  ] as const)(
    'tells once of a stored %s park, never again once dismissed',
    async (reason, attempts) => {
      const o = startWith(record({ state: { kind: 'parked', reason }, attempts }))
      expect(o.list()[0]?.notice).toEqual({ kind: 'needs-attention', reason })
      await o.userAction('Ubuntu', 'notice-seen')
      const dismissed = o.list()[0]
      expect(dismissed?.notice).toBeUndefined()
      expect(startWith(dismissed ?? record({})).list()[0]?.notice).toBeUndefined()
    }
  )

  it.each<Partial<WslMoveOrchestratorRecord>>([
    { state: { kind: 'parked', reason: 'export-incomplete' }, attempts: 1 },
    { state: { kind: 'parked', reason: 'host-update-required' }, attempts: 3 },
    { state: { kind: 'parked', reason: 'declined' } },
    { state: { kind: 'parked', reason: 'manifest-too-large' }, answer: { choice: 'not-asked' } },
    { state: { kind: 'parked', reason: 'attempts-exhausted' }, attempts: 3, userAsked: true }
  ])(
    'tells nothing of a park a build re-arms, the user chose, or the user’s own move reached',
    (overrides) => {
      expect(startWith(record(overrides)).list()[0]?.notice).toBeUndefined()
    }
  )
})
