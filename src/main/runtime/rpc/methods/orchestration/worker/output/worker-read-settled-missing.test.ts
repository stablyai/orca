import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const fixtures: WorkerReleaseFixture[] = []
const transcripts: string[] = []

function setup(): WorkerReleaseFixture {
  const fixture = createWorkerReleaseFixture()
  fixtures.push(fixture)
  return fixture
}

function saveTranscript(f: WorkerReleaseFixture, dispatchId: string, text: string): void {
  const resource = f.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
  const transcriptPath = f.saveSession(resource.id, `settled-missing-${randomUUID()}`)
  transcripts.push(transcriptPath)
  writeFileSync(
    transcriptPath,
    `${JSON.stringify({
      type: 'assistant',
      uuid: 'msg-1',
      timestamp: '2026-11-24T00:00:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text }] }
    })}\n`
  )
}

afterEach(() => {
  for (const transcriptPath of transcripts.splice(0)) {
    rmSync(transcriptPath, { force: true })
  }
  for (const fixture of fixtures.splice(0)) {
    fixture.db.close()
  }
  vi.restoreAllMocks()
})

describe('worker-read for a settled worker whose terminal is gone (#19219)', () => {
  it('serves the saved transcript without touching custody, but still refuses identity changes and active workers', async () => {
    const f = setup()
    const { dispatchId } = await f.startSettledWorker()
    saveTranscript(f, dispatchId, 'post-worktree-rm transcript')
    await f.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
    const kept = f.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
    expect(kept).toMatchObject({ release_state: 'retained', retained_reason: 'user_kept' })

    f.goneAfterSettle()
    const result = await f.call('orchestration.workerRead', { dispatch: dispatchId })
    expect(result).toMatchObject({
      dispatchId,
      source: 'transcript',
      archived: true,
      status: { liveness: 'unverifiable' }
    })
    expect(JSON.stringify(result)).toContain('post-worktree-rm transcript')
    expect(f.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      release_state: kept.release_state,
      ownership_state: kept.ownership_state,
      retained_reason: 'user_kept'
    })
    expect(f.db.terminalArchives.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'terminal' })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    f.terminalBack()
    vi.mocked(f.runtime.parts.records.getTerminalProcessIncarnation).mockReturnValue(
      'pty-other:99999999-9999-4999-8999-999999999999'
    )
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    const active = setup()
    const { dispatchId: activeDispatch } = await active.startWorker()
    saveTranscript(active, activeDispatch, 'active output')
    active.goneAfterSettle()
    await expect(
      active.call('orchestration.workerRead', { dispatch: activeDispatch })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })
  })
})
