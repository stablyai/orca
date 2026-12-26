import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'

const MIN = 60_000

describe('a move whose preview keeps failing', () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator

  const reports = () =>
    vi
      .mocked(ports.track)
      .mock.calls.filter(([, , , event]) => event?.kind === 'backoff-over-a-day')

  beforeEach(() => {
    ports = fakePorts({ presence: () => 'away' })
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it('is reported once after a day, and again after it recovers', async () => {
    const failFor = async (hours: number) => {
      for (let step = 0; step < hours * 12; step++) {
        await ports.advance(5 * MIN)
      }
    }
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(23)
    expect(reports()).toHaveLength(0)
    await failFor(72)
    expect(reports()).toHaveLength(1)
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_nothing_new'
    })
    await failFor(7)
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(30)
    expect(reports()).toHaveLength(2)
  })

  it('is reported with its reason, not when its notice is dismissed first', async () => {
    const kept: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'backoff', nextAttemptAt: 60 * MIN, reason: 'broken', retries: 20 },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice: { kind: 'moved', migrationId: 'earlier' }
    }
    orchestrator.dispose()
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
    const causes = () => reports().map(([, , cause]) => cause)

    await orchestrator.userAction('Ubuntu', 'notice-seen')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
    expect(causes()).toEqual([])
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    ports.clock.now = 60 * MIN
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(causes()).toEqual([expect.objectContaining({ outcome: 'reset', detail: 'broken' })])
  })
})
