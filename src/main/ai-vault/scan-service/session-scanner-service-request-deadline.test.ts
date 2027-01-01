import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSessionTitleRequest } from '#shared/ai-vault/contracts/ai-vault-session-title'
import Database from '../../sqlite/sync-database'
import { setActiveSink } from '../../observability/tracer'
import {
  readAiVaultSessionTitlesFromFiles,
  type AiVaultSessionTitleReadResult
} from '../session-titles/session-title-file-reader'
import {
  invalidateAiVaultBackgroundCache,
  resetAiVaultScannerBackgroundForTests,
  resolveAiVaultSessionTitlesInBackground
} from './session-scanner-background'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  type AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

const serviceTitlesSpy =
  vi.fn<(requests: AiVaultSessionTitleRequest[]) => Promise<AiVaultSessionTitleReadResult>>()

vi.mock(
  '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  () => ({
    getNativeOpenCodeSqliteClient: async () => ({
      closeAntigravitySummaryWorkspaces: async () => {},
      readAntigravitySummaryTitles: async ({
        dbPath,
        conversationIds
      }: {
        dbPath: string
        conversationIds: string[]
      }) => {
        const db = new Database(dbPath, { readonly: true })
        try {
          return conversationIds.flatMap((id) => {
            const row = db
              .prepare('SELECT title FROM conversation_summaries WHERE conversation_id = ?')
              .get(id)
            const title =
              typeof row === 'object' &&
              row !== null &&
              'title' in row &&
              typeof row.title === 'string'
                ? row.title
                : null
            return title ? [[id, title]] : []
          })
        } finally {
          db.close()
        }
      }
    })
  })
)

vi.mock('./session-scanner-service-spawn', () => ({
  clearAiVaultServiceRestartCircuit: vi.fn(),
  invalidateAiVaultServiceCache: vi.fn(() => Promise.resolve()),
  listAiVaultSubagentSessionsInService: vi.fn(),
  readAiVaultFirstUserPromptInService: vi.fn(),
  resetAiVaultScannerServiceForTests: vi.fn(),
  resolveAiVaultSessionTitlesInService: (requests: AiVaultSessionTitleRequest[]) =>
    serviceTitlesSpy(requests),
  scanAiVaultSessionsInService: vi.fn(() => Promise.resolve({ sessions: [], truncated: false }))
}))

const TIMEOUT = 'AI Vault service timed out after 15000ms.'

function startClient(children: FakeChild[]): AiVaultScannerServiceClient {
  return new AiVaultScannerServiceClient({
    processFactory: () => {
      const child = new FakeChild()
      children.push(child)
      // The client attaches its listeners synchronously after the factory returns.
      queueMicrotask(() =>
        child.emit('message', {
          type: 'ready',
          protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
          pid: children.length
        })
      )
      return fakeProcess(child)
    },
    init: () => ({ sessionParseCache: null, sessionSearch: null })
  })
}

// Titles honor the child's abort signal, so the real child acknowledges a cancel; subagents and
// first-prompt reads do not.
const TITLES: AiVaultServiceRequestBody = {
  type: 'request',
  operation: 'titles',
  requests: [{ agent: 'claude', sessionId: 'session', transcriptPath: '/sessions/session.jsonl' }]
}

/** Sends a request through the newest child and returns its id plus how the call ended. */
async function sendSlowRequest(
  client: AiVaultScannerServiceClient,
  children: FakeChild[],
  request: AiVaultServiceRequestBody
): Promise<{ id: number; outcome: Promise<string> }> {
  const outcome = client.request(request).then(
    () => 'resolved',
    (error: Error) => error.message
  )
  // Lets the child report ready; the request deadline starts once the child has the request.
  await vi.advanceTimersByTimeAsync(0)
  const child = children.at(-1)!
  const sent = child.sent.findLast(
    (message): message is { type: 'request'; id: number } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'request'
  )
  if (!sent) {
    throw new Error('request was not sent')
  }
  return { id: sent.id, outcome }
}

let tempRoots: string[] = []

afterEach(async () => {
  setActiveSink(null)
  vi.useRealTimers()
  serviceTitlesSpy.mockReset()
  resetAiVaultScannerBackgroundForTests()
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

describe('AiVaultScannerServiceClient request deadlines', () => {
  it('fails only the overdue request while the child acknowledges the cancel, so it never restarts', async () => {
    vi.useFakeTimers()
    const spans: unknown[] = []
    setActiveSink({ push: (record) => spans.push(record), flush() {}, close() {} })
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      // More overdue requests than the restart circuit's three faults per minute.
      for (let round = 0; round < 4; round++) {
        const { id, outcome } = await sendSlowRequest(client, children, TITLES)
        await vi.advanceTimersByTimeAsync(15_000)
        await expect(outcome).resolves.toBe(TIMEOUT)
        expect(children[0]!.sent).toContainEqual({ type: 'cancel', id })
        await vi.advanceTimersByTimeAsync(500)
        // A cancelled read either unwinds with an error or finishes first; both release the lane.
        children[0]!.emit(
          'message',
          round % 2 === 0
            ? { type: 'error', id, message: 'cancelled', retryable: true }
            : { type: 'result', id, operation: 'titles', value: { titles: [] } }
        )
      }
      expect(spans).toContainEqual(
        expect.objectContaining({
          name: 'aiVault.service.requestTimeout',
          attributes: { operation: 'titles' }
        })
      )
      expect(children).toHaveLength(1)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      expect(children[0]!.killed).toBe(false)

      const { id, outcome } = await sendSlowRequest(client, children, TITLES)
      children[0]!.emit('message', {
        type: 'result',
        id,
        operation: 'titles',
        value: { titles: [] }
      })
      await expect(outcome).resolves.toBe('resolved')
    } finally {
      client.dispose()
    }
  })

  it('retires a child that does not acknowledge the cancel and moves queued requests on', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      const hung = await sendSlowRequest(client, children, TITLES)
      void client.request(TITLES).catch(() => undefined)
      await vi.advanceTimersByTimeAsync(15_000)
      await expect(hung.outcome).resolves.toBe(TIMEOUT)
      expect(children[0]!.sent).toContainEqual({ type: 'cancel', id: hung.id })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      await vi.advanceTimersByTimeAsync(1)
      expect(children[0]!.sent).toContainEqual({ type: 'shutdown' })

      // The queued call is sent to the replacement child rather than waiting on the hung one.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(children).toHaveLength(2)
      expect(children[1]!.sent).toContainEqual(
        expect.objectContaining({ type: 'request', operation: 'titles' })
      )
    } finally {
      client.dispose()
    }
  })
})

describe('resolveAiVaultSessionTitlesInBackground stat cache', () => {
  async function backdate(paths: string[], ageSec = 120): Promise<void> {
    const t = new Date(Date.now() - ageSec * 1_000)
    await Promise.all(paths.map((p) => utimes(p, t, t).catch(() => undefined)))
  }

  function updateSummaryTitle(dbPath: string, id: string, title: string, checkpoint = false): void {
    const db = new Database(dbPath)
    try {
      db.pragma('journal_mode = WAL')
      db.exec(
        'CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL, title TEXT)'
      )
      if (checkpoint) {
        db.pragma('wal_checkpoint(PASSIVE)')
      }
      db.prepare(
        'INSERT INTO conversation_summaries (conversation_id, workspace_uris, title) VALUES (?, ?, ?) ON CONFLICT(conversation_id) DO UPDATE SET title = excluded.title'
      ).run(id, '[]', title)
    } finally {
      db.close()
    }
  }

  async function setupFixture() {
    const root = await mkdtemp(join(tmpdir(), 'orca-title-answers-'))
    tempRoots.push(root)
    const claudePath = join(root, 'claude.jsonl')
    const codexDir = join(root, 'codex', 'sessions', '2027', '01', '01')
    const codexIndex = join(root, 'codex', 'session_index.jsonl')
    const codexPath = join(codexDir, 'rollout-cx-1.jsonl')
    const agHome = join(root, 'ag')
    const agLogDir = join(agHome, 'brain', 'ag-1', '.system_generated', 'logs')
    const agPath = join(agLogDir, 'transcript.jsonl')
    const agDb = join(agHome, 'conversation_summaries.db')
    await Promise.all([mkdir(codexDir, { recursive: true }), mkdir(agLogDir, { recursive: true })])
    await Promise.all([
      writeFile(
        claudePath,
        `${JSON.stringify({ type: 'custom-title', customTitle: 'Claude 1', sessionId: 'cl-1' })}\n`
      ),
      writeFile(codexPath, '{}\n'),
      writeFile(codexIndex, `${JSON.stringify({ id: 'cx-1', thread_name: 'Codex 1' })}\n`),
      writeFile(
        agPath,
        `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T00:00:00Z', content: '<USER_REQUEST>\nfirst prompt text\n</USER_REQUEST>' })}\n`
      )
    ])
    updateSummaryTitle(agDb, 'ag-1', 'Ag 1')
    const allPaths = [claudePath, codexPath, codexIndex, agPath, agDb, `${agDb}-wal`]
    await backdate(allPaths)
    const requests: AiVaultSessionTitleRequest[] = [
      { agent: 'claude', sessionId: 'cl-1', transcriptPath: claudePath },
      { agent: 'codex', sessionId: 'cx-1', transcriptPath: codexPath },
      { agent: 'antigravity', sessionId: 'ag-1', transcriptPath: agPath },
      { agent: 'claude', sessionId: 'no-path' },
      { agent: 'claude', sessionId: 'missing', transcriptPath: join(root, 'missing.jsonl') }
    ]
    return { claudePath, codexIndex, agDb, agPath, allPaths, requests }
  }

  it('skips the helper when unchanged, clears on invalidation, and sees renames including mid-read', async () => {
    const { claudePath, codexIndex, agDb, allPaths, requests } = await setupFixture()
    let onRead: (() => Promise<void>) | null = null
    serviceTitlesSpy.mockImplementation(async (batch) => {
      const result = await readAiVaultSessionTitlesFromFiles(batch)
      const hook = onRead
      onRead = null
      if (hook) {
        await hook()
      }
      return result
    })

    expect(
      (await resolveAiVaultSessionTitlesInBackground(requests)).titles.map((t) => t.title)
    ).toEqual(['Claude 1', 'Codex 1', 'Ag 1'])
    expect(serviceTitlesSpy).toHaveBeenCalledTimes(1)

    expect(
      (await resolveAiVaultSessionTitlesInBackground(requests)).titles.map((t) => t.title)
    ).toEqual(['Claude 1', 'Codex 1', 'Ag 1'])
    expect(serviceTitlesSpy).toHaveBeenCalledTimes(1)

    await invalidateAiVaultBackgroundCache([])
    await resolveAiVaultSessionTitlesInBackground(requests)
    expect(serviceTitlesSpy).toHaveBeenCalledTimes(2)

    const tracked = requests.slice(0, 3)
    const writeAll = async (n: number, ageSec: number): Promise<void> => {
      await appendFile(
        claudePath,
        `${JSON.stringify({ type: 'custom-title', customTitle: `Claude ${n}`, sessionId: 'cl-1' })}\n`
      )
      await appendFile(codexIndex, `${JSON.stringify({ id: 'cx-1', thread_name: `Codex ${n}` })}\n`)
      updateSummaryTitle(agDb, 'ag-1', `Ag ${n}`, true)
      await backdate(allPaths, ageSec)
    }

    await writeAll(2, 180)
    // Land a second rename while pass 2 is reading pass 2's snapshot; pass 3 must still see it.
    onRead = () => writeAll(3, 120)
    expect(
      (await resolveAiVaultSessionTitlesInBackground(tracked)).titles.map((t) => t.title)
    ).toEqual(['Claude 2', 'Codex 2', 'Ag 2'])
    expect(
      (await resolveAiVaultSessionTitlesInBackground(tracked)).titles.map((t) => t.title)
    ).toEqual(['Claude 3', 'Codex 3', 'Ag 3'])

    const callsAfter = serviceTitlesSpy.mock.calls.length
    expect(
      (await resolveAiVaultSessionTitlesInBackground(tracked)).titles.map((t) => t.title)
    ).toEqual(['Claude 3', 'Codex 3', 'Ag 3'])
    expect(serviceTitlesSpy).toHaveBeenCalledTimes(callsAfter)
  })

  it('retries after a transient read failure instead of settling a fallback title', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-title-lock-'))
    tempRoots.push(root)
    const agLogDir = join(root, 'brain', 'ag-1', '.system_generated', 'logs')
    await mkdir(agLogDir, { recursive: true })
    const agPath = join(agLogDir, 'transcript.jsonl')
    await writeFile(
      agPath,
      `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T00:00:00Z', content: '<USER_REQUEST>\nfirst prompt text\n</USER_REQUEST>' })}\n`
    )
    const agDb = join(root, 'conversation_summaries.db')
    const lockDb = new Database(agDb)
    try {
      lockDb.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL, title TEXT)'
      )
      lockDb
        .prepare('INSERT INTO conversation_summaries VALUES (?,?,?)')
        .run('ag-1', '[]', 'My renamed chat')
      await backdate([agPath, agDb])
      serviceTitlesSpy.mockImplementation((batch) => readAiVaultSessionTitlesFromFiles(batch))
      const requests: AiVaultSessionTitleRequest[] = [
        { agent: 'antigravity', sessionId: 'ag-1', transcriptPath: agPath }
      ]

      lockDb.exec('BEGIN EXCLUSIVE')
      expect(
        (await resolveAiVaultSessionTitlesInBackground(requests)).titles.map((t) => t.title)
      ).toEqual(['first prompt text'])
      lockDb.exec('ROLLBACK')

      expect(
        (await resolveAiVaultSessionTitlesInBackground(requests)).titles.map((t) => t.title)
      ).toEqual(['My renamed chat'])
      expect(serviceTitlesSpy).toHaveBeenCalledTimes(2)

      expect(
        (await resolveAiVaultSessionTitlesInBackground(requests)).titles.map((t) => t.title)
      ).toEqual(['My renamed chat'])
      expect(serviceTitlesSpy).toHaveBeenCalledTimes(2)
    } finally {
      lockDb.close()
    }
  })
})
