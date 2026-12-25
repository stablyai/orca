import { describe, expect, it } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf } from './wsl-move-orchestrator.test-support'
import { applyWslMoveMenuMove } from './wsl-move-orchestrator-external-transitions'
import { mayStartWslMove } from './wsl-move-orchestrator-transitions'

const record = (
  state: WslMoveOrchestratorState,
  answer: WslMoveOrchestratorRecord['answer'] = null
): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state,
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer
})

function orchestratorWith(saved: WslMoveOrchestratorRecord) {
  const ports = fakePorts({
    load: () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey('Ubuntu'), saved]]),
      unknownKeys: new Set()
    }),
    movedDistros: () => ['Ubuntu'],
    finishedMove: () => ({ migrationId: 'm9', distroGuid: 'old' })
  })
  return { ports, orchestrator: new WslMoveOrchestrator(ports) }
}

describe('a move from a project’s menu', () => {
  it('unparks a Not now with its answer kept, so a replaced distro can still be offered', async () => {
    const until = 4_000_000_000_000
    const { ports, orchestrator } = orchestratorWith(
      record({ kind: 'parked', reason: 'not-now', until }, { choice: 'not-now', until })
    )
    orchestrator.userMoveCommitted('Ubuntu')
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'pending' },
      answer: { choice: 'not-now', until }
    })
    ports.checkMovedDistro = async () => 'replaced'
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('distro-replaced')
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })

  it('keeps a release-here decline as Don’t ask again: nothing auto-moves, a replaced distro is still offered', async () => {
    const { ports, orchestrator } = orchestratorWith(
      record({ kind: 'parked', reason: 'declined', cause: 'released-here' })
    )
    orchestrator.userMoveCommitted('Ubuntu')
    const unparked = orchestrator.list()[0]!
    expect(unparked).toMatchObject({ state: { kind: 'pending' }, answer: { choice: 'not-asked' } })
    expect(mayStartWslMove(unparked, 'connect', ports.now(), ports.appVersion)).toBe(false)
    ports.checkMovedDistro = async () => 'replaced'
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('distro-replaced')
    expect(orchestrator.list()[0]?.answer).toEqual({ choice: 'not-asked' })
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })

  it('leaves idle, pending and a pending host Remove as they are, so the prompt still shows', () => {
    for (const state of [
      { kind: 'idle' },
      { kind: 'pending' },
      { kind: 'parked', reason: 'removal-pending' }
    ] satisfies WslMoveOrchestratorState[]) {
      const before = record(state)
      expect(applyWslMoveMenuMove(before, 1)).toBe(before)
    }
  })
})
