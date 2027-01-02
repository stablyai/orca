import { randomUUID } from 'node:crypto'
import { appendFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAILBOX_REPO,
  mailboxLayoutStore
} from '../../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import {
  closeTabFirst,
  registerBoundPty
} from '../../../../../terminal/layout/bind-first-pane.test-fixture'
import { encodeWorkerOutputCursor } from '../../../../../orchestration/workers/transcripts/worker-output-cursor'
import { createWorkerTranscriptBoundaryCheckpoint } from '../../../../../orchestration/workers/transcripts/worker-transcript-source-identity'
import {
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const fixtures: WorkerReleaseFixture[] = []
const transcripts: string[] = []

function setup(...args: Parameters<typeof createWorkerReleaseFixture>): WorkerReleaseFixture {
  const fixture = createWorkerReleaseFixture(...args)
  fixtures.push(fixture)
  return fixture
}

function reply(uuid: string, text: string): string {
  return `${JSON.stringify({
    type: 'assistant',
    uuid,
    timestamp: '2026-11-24T00:00:00.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text }] }
  })}\n`
}

function saveTranscript(f: WorkerReleaseFixture, dispatchId: string, text: string) {
  const resource = f.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
  const id = `settled-missing-${randomUUID()}`
  const transcriptPath = f.saveSession(resource.id, id)
  transcripts.push(transcriptPath)
  writeFileSync(transcriptPath, reply('msg-1', text))
  return { key: 'session_id', id, transcriptPath } as const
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

it('resumes across release only at the same transcript boundary', async () => {
  const f = setup()
  const { dispatchId } = await f.startSettledWorker()
  const providerSession = saveTranscript(f, dispatchId, 'draft')
  vi.mocked(f.runtime.parts.workers.getExactWorkerProviderSession).mockReturnValue({
    paneKey: workerPaneKey,
    processIncarnation: workerIncarnation,
    agent: 'claude',
    providerSession,
    observedAt: 0
  })
  const live = await f.call('orchestration.workerRead', { dispatch: dispatchId })
  if (!live || typeof live !== 'object' || !('cursor' in live)) {
    throw new Error('Expected a live transcript cursor')
  }
  appendFileSync(providerSession.transcriptPath, reply('msg-2', 'final'))
  await expect(
    f.call('orchestration.workerRelease', { dispatch: dispatchId })
  ).resolves.toMatchObject({
    state: 'released'
  })
  const resume = () =>
    f.call('orchestration.workerRead', { dispatch: dispatchId, cursor: live.cursor })
  await expect(resume()).resolves.toMatchObject({
    archived: true,
    transcript: { messages: [{ blocks: [{ text: 'final' }] }] }
  })
  writeFileSync(providerSession.transcriptPath, reply('msg-1', 'other') + reply('msg-2', 'final'))
  await expect(resume()).rejects.toMatchObject({ code: 'source_changed' })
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

  it('treats a closed tab as gone only once its host proves that exact process ended', async () => {
    const f = setup(mailboxLayoutStore())
    const { dispatchId } = await f.startSettledWorker()
    saveTranscript(f, dispatchId, 'closed-tab transcript')
    // From here the runtime answers from its own records of a closed terminal.
    vi.mocked(f.runtime.parts.queries.showTerminal).mockRestore()
    vi.mocked(f.runtime.parts.records.getTerminalPaneKey).mockRestore()
    vi.mocked(f.runtime.parts.records.getTerminalProcessIncarnation).mockRestore()
    const worktreeId = `${MAILBOX_REPO.id}::${MAILBOX_REPO.path}`
    const incarnationId = '11111111-1111-4111-8111-111111111111'
    registerBoundPty(f.runtime, 'pty-worker', worktreeId, null, {
      tabId: 'tab_worker',
      leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      incarnationId,
      terminalHandle: 'term_worker'
    })
    closeTabFirst(f.runtime, { worktreeId, tabId: 'tab_worker' })
    await f.runtime.parts.exits.onPtyExit('pty-worker', 0, incarnationId, {
      hostExitConfirmed: true
    })
    await expect(f.runtime.parts.queries.showTerminal('term_worker')).resolves.toMatchObject({
      connected: false,
      orphaned: true
    })

    const read = () => f.call('orchestration.workerRead', { dispatch: dispatchId })
    f.loseWorkerTerminal(async () => {
      throw new Error('host out of reach')
    })
    await expect(read()).rejects.toMatchObject({ code: 'worker_identity_changed' })
    f.loseWorkerTerminal(async () => ({
      processes: [{ id: 'pty-worker', incarnationId, cwd: '', title: '' }],
      inProcessOwner: false
    }))
    await expect(read()).rejects.toMatchObject({ code: 'worker_identity_changed' })

    f.loseWorkerTerminal(async () => ({ processes: [], inProcessOwner: false }))
    expect(JSON.stringify(await read())).toContain('closed-tab transcript')
    await expect(
      f.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'released', processAction: 'none' })
  })
})

it('reports hasMore on file-backed transcript tail, limit, and byte-budget continuation reads', async () => {
  const f = setup()
  const { dispatchId } = await f.startSettledWorker()
  const oversized = Array.from(
    { length: 30 },
    (_, index) =>
      `${JSON.stringify({
        type: 'assistant',
        uuid: `fb-${index}`,
        timestamp: '2026-11-24T00:00:00.000Z',
        message: {
          role: 'assistant',
          content: Array.from({ length: 6 }, () => ({
            type: 'text',
            text: index === 29 ? '界'.repeat(1_201) : '界'.repeat(1_200)
          }))
        }
      })}\n`
  ).join('')
  const resource = f.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
  const transcriptPath = f.saveSession(resource.id, `hasmore-${randomUUID()}`)
  transcripts.push(transcriptPath)
  writeFileSync(transcriptPath, oversized)
  f.goneAfterSettle()

  const readPage = async (args: { cursor?: string; limit?: number }) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.workerRead returns transcript page shape for file-backed transcripts.
    (await f.call('orchestration.workerRead', { dispatch: dispatchId, ...args })) as {
      sourceIdentity: string
      cursor: string
      transcript: { messages: { id: string }[]; hasMore?: boolean }
    }

  const tail = await readPage({ limit: 1 })
  expect(tail.transcript.hasMore).toBe(false)

  const startCursor = encodeWorkerOutputCursor(
    dispatchId,
    'transcript',
    tail.sourceIdentity,
    0,
    createWorkerTranscriptBoundaryCheckpoint(Buffer.alloc(0))
  )
  const collect = async (limit: number) => {
    const ids: string[] = []
    let cursor = startCursor
    let pages = 0
    let hasMore = true
    while (hasMore) {
      const page = await readPage({ cursor, limit })
      ids.push(...page.transcript.messages.map((m) => m.id))
      cursor = page.cursor
      hasMore = Boolean(page.transcript.hasMore)
      pages++
      expect(pages).toBeLessThanOrEqual(30)
    }
    return { ids, pages }
  }

  const expectedIds = Array.from({ length: 30 }, (_, index) => `fb-${index}`)
  const byLimit = await collect(12)
  expect(byLimit.pages).toBe(3)
  expect(byLimit.ids).toEqual(expectedIds)

  const byBytes = await collect(40)
  expect(byBytes.pages).toBeGreaterThanOrEqual(2)
  expect(byBytes.ids).toEqual(expectedIds)
})
