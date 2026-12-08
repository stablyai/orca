import { afterEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS } from './wsl-move-orchestrator-transitions'

const RETRY = WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS

/** The window still reloading: the first start cannot read its panes; later ones run. */
function windowFirstUnavailable(): Fake['start'] {
  let calls = 0
  return vi.fn(async (_d, _s, _f, _i, prepare?: () => Promise<void>) => {
    calls++
    if (calls === 1) {
      throw new Error('wsl_move_window_unavailable')
    }
    await prepare?.()
    return moved
  })
}

describe("the user's move waiting on the window, with Stage 2 off", () => {
  const running: WslMoveOrchestrator[] = []
  const open = (ports: Fake): WslMoveOrchestrator => {
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return orchestrator
  }
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    vi.restoreAllMocks()
  })

  it('retries on its timer instead of staying in backoff', async () => {
    const ports = fakePorts({ autoMovesBridgeProjects: () => false })
    ports.start = windowFirstUnavailable()
    const orchestrator = open(ports)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      kind: 'backoff',
      reason: 'wsl_move_window_unavailable'
    })
    await ports.advance(RETRY)
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(2)
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it('resumes after a relaunch on the next connect', async () => {
    const before = fakePorts({ autoMovesBridgeProjects: () => false })
    before.start = vi.fn(async () => {
      throw new Error('wsl_move_window_unavailable')
    })
    const first = open(before)
    await first.userAction('Ubuntu', 'retry')
    await first.whenIdle()
    first.dispose()
    const records = new Map(before.saved)
    expect([...records.values()][0]).toMatchObject({ userAsked: true })
    const after = fakePorts({
      autoMovesBridgeProjects: () => false,
      load: () => ({ kind: 'readable', records, unknownKeys: new Set() })
    })
    after.clock.now = before.clock.now + RETRY
    const relaunched = open(after)
    await relaunched.trigger('Ubuntu', 'connect')
    await relaunched.whenIdle()
    expect(after.start).toHaveBeenCalledTimes(1)
    expect(stateOf(relaunched, 'Ubuntu')?.kind).toBe('done')
  })

  it('turns a re-take’s automations on only when its move starts', async () => {
    const record: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'backoff', nextAttemptAt: 0, reason: 'wsl_move_window_unavailable' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      userAsked: true,
      userAskedAt: 0,
      retakeAutomations: [{ ids: ['auto-1'], projects: ['repo:r1'] }]
    }
    const ports = fakePorts({
      autoMovesBridgeProjects: () => false,
      load: () => ({
        kind: 'readable',
        records: new Map([[wslMoveJournalKey('Ubuntu'), record]]),
        unknownKeys: new Set()
      })
    })
    ports.start = windowFirstUnavailable()
    const orchestrator = open(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    expect(ports.turnOnRetakeAutomations).not.toHaveBeenCalled()
    expect(orchestrator.list()[0]?.retakeAutomations).toEqual(record.retakeAutomations)
    await ports.advance(RETRY)
    await orchestrator.whenIdle()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
    expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })
})
