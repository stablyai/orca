// Orca's own move tells the user which projects it left on this computer for a path conflict:
// with no dialog, nothing else would say that they still open through the bridge.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WslMoveRefusedProject,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'
import { createWslMoveOrchestratorStore } from './wsl-move-orchestrator-store'

const movedLeaving = (left: WslMoveRefusedProject[]): WslMoveResult => ({
  outcome: 'moved',
  migrationId: 'm1',
  phase: 'retained',
  reloadRequired: true,
  refused: left
})

describe('the notice of what an automatic move left on this computer', () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator

  beforeEach(() => {
    ports = fakePorts()
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  const startReturns = (result: WslMoveResult) => vi.mocked(ports.start).mockResolvedValue(result)

  it('names a folder workspace it left for saved state it could not move', async () => {
    startReturns(
      movedLeaving([
        { kind: 'folder-workspace', id: 'notes', reason: 'saved-state-blocked', details: ['x'] }
      ])
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({
      skipped: [{ id: 'notes', kind: 'folder', reason: 'saved-state-blocked' }]
    })
  })
})

describe('a skipped list in the sidecar', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-skipped-notice-'))
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const readBack = (notice: unknown): WslMoveOrchestratorRecord | undefined => {
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    store.load()
    const record = {
      distro: 'Ubuntu',
      state: { kind: 'done', migrationId: 'm1' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a notice another build wrote, read back through the schema.
    store.save(new Map([[wslMoveJournalKey('Ubuntu'), record as WslMoveOrchestratorRecord]]))
    const read = createWslMoveOrchestratorStore(userDataPath, () => 42).load()
    return read.kind === 'readable' ? read.records.get(wslMoveJournalKey('Ubuntu')) : undefined
  }
  const roundTrip = (notice: unknown) => readBack(notice)?.notice

  it('reads back a folder workspace left for its saved state', () => {
    const skipped = [{ id: 'notes', kind: 'folder', reason: 'saved-state-blocked' }]
    expect(roundTrip({ kind: 'left-behind', skipped })).toEqual({ kind: 'left-behind', skipped })
  })
})
