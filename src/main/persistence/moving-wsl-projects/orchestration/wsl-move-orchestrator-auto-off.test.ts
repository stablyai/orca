// With Orca's own moves off, a cut-off move still settles, and a move nothing will finish stops waiting.
import { describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { blocker, fakePorts, stateOf } from './wsl-move-orchestrator.test-support'

function saved(
  state: WslMoveOrchestratorState,
  extra: Partial<WslMoveOrchestratorRecord> = {}
): WslMoveOrchestratorRecord {
  return {
    distro: 'Ubuntu',
    state,
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    ...extra
  }
}

function launched(
  record: WslMoveOrchestratorRecord,
  overrides: Partial<WslMoveOrchestratorPorts> = {}
) {
  const ports = fakePorts({
    autoMovesBridgeProjects: () => false,
    load: () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey('Ubuntu'), record]]),
      unknownKeys: new Set()
    }),
    ...overrides
  })
  return { ports, orchestrator: new WslMoveOrchestrator(ports) }
}

const waiting = saved({ kind: 'waiting-for-host', migrationId: 'm1' })
const declined = saved(
  { kind: 'parked', reason: 'declined', cause: 'not-asked' },
  { answer: { choice: 'not-asked' } }
)
const notNow = saved(
  { kind: 'parked', reason: 'not-now', until: 9_000_000 },
  { answer: { choice: 'not-now', until: 9_000_000 } }
)
const inDoubt = { unsettledMove: () => 'in-doubt' as const }
const committed = async () => ({
  outcome: 'refused' as const,
  code: 'wsl_move_finished_earlier_move' as const,
  detail: 'finish-pending'
})

describe('a move cut off while its host was committing', () => {
  it.each([
    ['reset', waiting, async () => null, { kind: 'pending' }],
    ['committed', waiting, committed, { kind: 'parked', reason: 'finish-pending' }],
    ["the user's own, after Don't ask again", declined, committed, declined.state],
    ["reset, after Don't ask again", declined, async () => null, declined.state],
    ['reset, after Not now', notNow, async () => null, notNow.state]
  ])('settles on a wake and starts nothing (%s)', async (_label, record, settleMove, state) => {
    const settle = vi.fn(settleMove)
    const { ports, orchestrator } = launched(record, { ...inDoubt, settleMove: settle })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(settle).toHaveBeenCalledExactlyOnceWith('Ubuntu')
    expect(orchestrator.list()[0]?.answer).toEqual(record.answer)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual(state)
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })

  it('readies no host on a timer while nothing waits for it', async () => {
    const prepareHost = vi.fn(async () => 'ready' as const)
    const { orchestrator } = launched(saved({ kind: 'pending' }), {
      ...inDoubt,
      isHostReady: () => false,
      prepareHost
    })
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(prepareHost).not.toHaveBeenCalled()
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(prepareHost).toHaveBeenCalledOnce()
  })

  it.each([
    ['stopped distro', { prepareHost: async () => 'not-running' as const }],
    ['removed host', { hasHost: () => false }]
  ])('waits for a %s', async (_label, unreachable) => {
    const settleMove = vi.fn(async () => null)
    const { ports, orchestrator } = launched(waiting, { ...inDoubt, settleMove, ...unreachable })
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(settleMove).not.toHaveBeenCalled()
    ports.hasHost = () => true
    ports.prepareHost = async () => 'ready'
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(settleMove).toHaveBeenCalledOnce()
  })
})

describe("a waiting move while Orca's own moves are off", () => {
  const deferred: WslMoveOrchestratorState = { kind: 'deferred', blockers: [blocker], rechecks: 0 }
  const backoff: WslMoveOrchestratorState = {
    kind: 'backoff',
    nextAttemptAt: 9_000_000,
    reason: 'x'
  }

  it.each([
    ['busy terminals', deferred],
    ['a retry', backoff]
  ])('stops waiting on %s at launch, so the prompt asks', (_label, state) => {
    expect(stateOf(launched(saved(state)).orchestrator, 'Ubuntu')).toEqual({ kind: 'pending' })
  })

  it.each([
    ["the user's own", { userAsked: true, userAskedAt: 1_000 } as const, false],
    ["Orca's own, once they are on again", {}, true]
  ])('keeps %s', (_label, extra, on) => {
    const { orchestrator } = launched(saved(deferred, extra), {
      autoMovesBridgeProjects: () => on
    })
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual(deferred)
  })
})
