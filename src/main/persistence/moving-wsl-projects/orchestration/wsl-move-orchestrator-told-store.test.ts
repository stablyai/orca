// A dismissed stored-park notice stays dismissed across a restart through the real sidecar.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts } from './wsl-move-orchestrator.test-support'
import { createWslMoveOrchestratorStore } from './wsl-move-orchestrator-store'

describe('a told stored park in the sidecar', () => {
  let userDataPath: string
  const running: WslMoveOrchestrator[] = []
  const start = (): WslMoveOrchestrator => {
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    const orchestrator = new WslMoveOrchestrator(
      fakePorts({ load: store.load, save: store.save, isHostReady: vi.fn(() => false) })
    )
    running.push(orchestrator)
    return orchestrator
  }

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-told-store-'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    vi.restoreAllMocks()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('keeps toldOf, so the notice the user dismissed does not come back after a restart', async () => {
    // What an older build stored: Orca's own attempts spent, and nothing told.
    const legacy: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'parked', reason: 'attempts-exhausted' },
      attempts: 3,
      appVersion: '0.9.0',
      updatedAt: 0,
      answer: null
    }
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    store.load()
    store.save(new Map([[wslMoveJournalKey('Ubuntu'), legacy]]))

    const first = start()
    await first.trigger('Ubuntu', 'connect')
    expect(first.list()[0]?.notice).toEqual({
      kind: 'needs-attention',
      reason: 'attempts-exhausted'
    })
    await first.userAction('Ubuntu', 'notice-seen')
    await first.whenIdle()
    first.dispose()

    const reread = createWslMoveOrchestratorStore(userDataPath, () => 42).load()
    expect(
      reread.kind === 'readable' && reread.records.get(wslMoveJournalKey('Ubuntu'))
    ).toMatchObject({ toldOf: 'attempts-exhausted' })
    const restarted = start()
    await restarted.trigger('Ubuntu', 'connect')
    expect(restarted.list()[0]?.notice).toBeUndefined()
  })
})
