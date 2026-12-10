import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractAgentProviderSession } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { terminalTabSchema } from '../../../shared/workspace-session/workspace-session-tab-schemas'
import Database from '../../sqlite/sync-database'
import { closeCachedAntigravitySummaryDb } from '../scanners/antigravity/session-scanner-antigravity-summaries-db-cache'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readAiVaultSessionTitlesFromFiles } from './session-title-file-reader'
import type {
  AiVaultSessionTitleCache,
  CachedAiVaultSessionTitle
} from './session-title-file-reader'

import type { OpenCodeSqliteWorkerRequest } from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'

const titleQueryCounts = vi.hoisted(() => ({ reads: 0 }))

vi.mock(
  '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker((request: OpenCodeSqliteWorkerRequest) => {
        if (request.kind === 'antigravity-summary-titles') {
          titleQueryCounts.reads += 1
        }
        return handleOpenCodeSqliteRequest(request)
      }).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

const SESSION_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'
const SECOND_SESSION_ID = '1c7d5e42-8f3a-4b96-9d21-6a5b4c3d2e1f'
const THIRD_SESSION_ID = '5d2a9c14-7b3e-42f8-a6c0-8e1f4b7d9a23'
let root: string | undefined

afterEach(async () => {
  closeCachedAntigravitySummaryDb()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

describe('Antigravity session title resolution and persistence', () => {
  it('resolves named title from conversation_metadata.json and falls back to transcript prompt', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-title-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const logsDir = join(agyHome, 'brain', SESSION_ID, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const transcriptPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(
      transcriptPath,
      `${JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Investigate login timeout on remote hosts</USER_REQUEST>',
        created_at: '2026-12-01T10:00:00.000Z'
      })}\n`
    )

    const fallback = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(fallback.titles).toEqual([
      {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Investigate login timeout on remote hosts',
        kind: 'fallback'
      }
    ])

    const cacheDir = join(agyHome, 'cache')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      join(cacheDir, 'conversation_metadata.json'),
      JSON.stringify({
        conversations: {
          [SESSION_ID]: {
            summary: { ID: SESSION_ID, Title: 'Remote Login Timeout Fix' }
          }
        }
      })
    )

    const named = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(named.titles).toEqual([
      {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Remote Login Timeout Fix',
        kind: 'named'
      }
    ])

    const dbPath = join(agyHome, 'conversation_summaries.db')
    await writeFile(dbPath, 'not-a-sqlite-db')
    const singleReq = [{ agent: 'antigravity' as const, sessionId: SESSION_ID, transcriptPath }]
    titleQueryCounts.reads = 0
    expect((await readAiVaultSessionTitlesFromFiles(singleReq)).titles).toEqual(named.titles)
    expect((await readAiVaultSessionTitlesFromFiles(singleReq)).titles).toEqual(named.titles)
    expect(titleQueryCounts.reads).toBe(1)

    closeCachedAntigravitySummaryDb(dbPath)
    await rm(dbPath, { force: true })
    const pathOf = (id: string) =>
      join(agyHome, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
    const meta = {
      conversations: {
        [SESSION_ID]: { summary: { ID: SESSION_ID, Title: 'Stale Cache Title' } },
        [THIRD_SESSION_ID]: {
          summary: { ID: THIRD_SESSION_ID, Title: '<system-reminder>metadata</system-reminder>' }
        }
      }
    }
    await writeFile(join(cacheDir, 'conversation_metadata.json'), JSON.stringify(meta))
    const writer = new Database(dbPath)
    try {
      writer.pragma('journal_mode = WAL')
      writer.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_uris TEXT NOT NULL)'
      )
      const ins = writer.prepare(
        'INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES (?, ?, ?)'
      )
      ins.run(SESSION_ID, 'Remote Login Timeout Fix', '[]')
      ins.run(SECOND_SESSION_ID, '# AGENTS.md instructions cleanup', '[]')
      ins.run(THIRD_SESSION_ID, '   ', '[]')

      const requests = [
        singleReq[0]!,
        {
          agent: 'antigravity' as const,
          sessionId: SECOND_SESSION_ID,
          transcriptPath: pathOf(SECOND_SESSION_ID)
        },
        {
          agent: 'antigravity' as const,
          sessionId: THIRD_SESSION_ID,
          transcriptPath: pathOf(THIRD_SESSION_ID)
        }
      ]
      const namedRow = (sessionId: string, title: string) => ({
        agent: 'antigravity',
        sessionId,
        title,
        kind: 'named'
      })
      titleQueryCounts.reads = 0
      const renamed = await readAiVaultSessionTitlesFromFiles(requests)
      expect(renamed.titles).toEqual([
        namedRow(SESSION_ID, 'Remote Login Timeout Fix'),
        namedRow(SECOND_SESSION_ID, '# AGENTS.md instructions cleanup'),
        namedRow(THIRD_SESSION_ID, '<system-reminder>metadata</system-reminder>')
      ])
      expect(titleQueryCounts.reads).toBe(1)
      expect((await readAiVaultSessionTitlesFromFiles(requests)).titles).toEqual(renamed.titles)
      expect(titleQueryCounts.reads).toBe(1)

      writer
        .prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?')
        .run('Renamed While Live', SESSION_ID)
      expect((await readAiVaultSessionTitlesFromFiles(singleReq)).titles).toEqual([
        namedRow(SESSION_ID, 'Renamed While Live')
      ])
      expect(titleQueryCounts.reads).toBe(2)

      const entries = new Map<string, CachedAiVaultSessionTitle>([
        [
          `antigravity\0${SESSION_ID}`,
          { agent: 'antigravity', sessionId: SESSION_ID, title: 'Old', transcriptPath }
        ]
      ])
      const cache: AiVaultSessionTitleCache = {
        get: (r) => entries.get(`${r.agent}\0${r.sessionId}`) ?? null,
        set: (t) => entries.set(`${t.agent}\0${t.sessionId}`, t)
      }
      const idOnly = await readAiVaultSessionTitlesFromFiles(
        [{ agent: 'antigravity', sessionId: SESSION_ID }],
        { cache }
      )
      expect(idOnly.titles).toEqual([namedRow(SESSION_ID, 'Renamed While Live')])
    } finally {
      writer.close()
    }
  })

  it('derives conversation_metadata.json across POSIX, Windows, and WSL paths', () => {
    expect(
      antigravityMetadataCachePathFromTranscriptPath(
        `/Users/dev/.gemini/antigravity-cli/brain/${SESSION_ID}/.system_generated/logs/transcript.jsonl`
      )
    ).toBe('/Users/dev/.gemini/antigravity-cli/cache/conversation_metadata.json')

    expect(
      antigravityMetadataCachePathFromTranscriptPath(
        `/home/a\\b/.gemini/antigravity-cli/brain/${SESSION_ID}/.system_generated/logs/transcript.jsonl`
      )
    ).toBe('/home/a\\b/.gemini/antigravity-cli/cache/conversation_metadata.json')

    expect(
      antigravityMetadataCachePathFromTranscriptPath(
        `C:\\Users\\dev\\.gemini\\antigravity-cli\\brain\\${SESSION_ID}\\.system_generated\\logs\\transcript_full.jsonl`
      )
    ).toBe('C:\\Users\\dev\\.gemini\\antigravity-cli\\cache\\conversation_metadata.json')

    expect(
      antigravityMetadataCachePathFromTranscriptPath(
        `\\\\wsl.localhost\\Ubuntu\\home\\dev\\.gemini\\antigravity-cli\\brain\\${SESSION_ID}\\.system_generated\\logs\\chunks\\transcript\\chunk_1.jsonl`
      )
    ).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.gemini\\antigravity-cli\\cache\\conversation_metadata.json'
    )

    expect(
      antigravitySummariesDbPathFromTranscriptPath(
        `/Users/dev/.gemini/antigravity-cli/brain/${SESSION_ID}/.system_generated/logs/transcript.jsonl`
      )
    ).toBe('/Users/dev/.gemini/antigravity-cli/conversation_summaries.db')
  })

  it('captures transcriptPath from Antigravity hooks and round-trips aiVaultTitle through persistence schema', () => {
    const transcriptPath = `/Users/dev/.gemini/antigravity-cli/brain/${SESSION_ID}/.system_generated/logs/transcript_full.jsonl`
    expect(
      extractAgentProviderSession('antigravity', {
        conversationId: SESSION_ID,
        transcriptPath
      })
    ).toEqual({
      key: 'conversation_id',
      id: SESSION_ID,
      transcriptPath
    })
    expect(
      extractAgentProviderSession('antigravity', {
        conversation_id: SESSION_ID,
        transcript_path: transcriptPath
      })
    ).toEqual({
      key: 'conversation_id',
      id: SESSION_ID,
      transcriptPath
    })

    const parsed = terminalTabSchema.parse({
      id: 'tab-1',
      ptyId: null,
      worktreeId: 'wt-1',
      title: 'zsh',
      aiVaultTitle: {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Remote Login Timeout Fix',
        kind: 'named'
      },
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    expect(parsed.aiVaultTitle).toEqual({
      agent: 'antigravity',
      sessionId: SESSION_ID,
      title: 'Remote Login Timeout Fix',
      kind: 'named'
    })
  })
})
