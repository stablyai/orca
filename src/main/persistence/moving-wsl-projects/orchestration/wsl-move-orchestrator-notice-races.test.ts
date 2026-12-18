// The user dismisses the notice of Orca's own move while a later step of the distro is under way:
// the step goes on (a notice is not a choice about the move), and never brings the notice back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, type Fake } from './wsl-move-orchestrator.test-support'

const earlier = { kind: 'moved', migrationId: 'm0' } as const

describe('a notice dismissed mid-step', () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator

  const startWith = (kept: WslMoveOrchestratorRecord) => {
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
  }
  const record = (overrides: Partial<WslMoveOrchestratorRecord>): WslMoveOrchestratorRecord => ({
    distro: 'Ubuntu',
    state: { kind: 'pending' },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    notice: earlier,
    ...overrides
  })
  const dismiss = () => orchestrator.userAction('Ubuntu', 'notice-seen')

  beforeEach(() => {
    ports = fakePorts()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it('does not stop the step, which still starts the move', async () => {
    startWith(record({}))
    vi.mocked(ports.preview).mockImplementationOnce(async (distro) => {
      await dismiss()
      return ready(distro)
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('is not brought back by the step that read it before', async () => {
    startWith(record({ state: { kind: 'done', migrationId: 'm0' } }))
    vi.mocked(ports.preview).mockImplementationOnce(async () => {
      await dismiss()
      return { outcome: 'refused', code: 'wsl_move_nothing_new' }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'done' } })
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  it('is cleared while the move runs, and stays cleared after it fails', async () => {
    startWith(record({}))
    vi.mocked(ports.start).mockImplementationOnce(async () => {
      await dismiss()
      expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'moving' } })
      expect(orchestrator.list()[0]?.notice).toBeUndefined()
      return { outcome: 'refused', code: 'wsl_move_host_unavailable' }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'backoff' } })
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })
})
