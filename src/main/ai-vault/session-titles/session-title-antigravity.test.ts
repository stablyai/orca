import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractAgentProviderSession } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { terminalTabSchema } from '../../../shared/workspace-session/workspace-session-tab-schemas'
import Database from '../../sqlite/sync-database'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readAiVaultSessionTitlesFromFiles } from './session-title-file-reader'
import type {
  AiVaultSessionTitleCache,
  CachedAiVaultSessionTitle
} from './session-title-file-reader'

vi.mock(
  '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

const SESSION_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'
const SECOND_SESSION_ID = '1c7d5e42-8f3a-4b96-9d21-6a5b4c3d2e1f'
const THIRD_SESSION_ID = '5d2a9c14-7b3e-42f8-a6c0-8e1f4b7d9a23'
let root: string | undefined

async function writeAgyTranscripts(
  agyHome: string,
  conversations: [string, string][]
): Promise<string[]> {
  return Promise.all(
    conversations.map(async ([sessionId, prompt]) => {
      const logsDir = join(agyHome, 'brain', sessionId, '.system_generated', 'logs')
      await mkdir(logsDir, { recursive: true })
      const transcriptPath = join(logsDir, 'transcript_full.jsonl')
      await writeFile(
        transcriptPath,
        `${JSON.stringify({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${prompt}</USER_REQUEST>`,
          created_at: '2026-12-01T10:00:00.000Z'
        })}\n`
      )
      return transcriptPath
    })
  )
}

afterEach(async () => {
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
  })

  it('takes the /resume picker name from conversation_summaries.db, even one that reads like prompt context', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-rename-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const transcriptPaths = await writeAgyTranscripts(agyHome, [
      [SESSION_ID, 'Investigate login timeout on remote hosts'],
      [SECOND_SESSION_ID, 'Tidy the agent instructions'],
      [THIRD_SESSION_ID, 'Cut a release']
    ])
    const db = new Database(join(agyHome, 'conversation_summaries.db'))
    try {
      db.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_uris TEXT NOT NULL)'
      )
      const insert = db.prepare(
        'INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES (?, ?, ?)'
      )
      insert.run(SESSION_ID, 'Remote Login Timeout Fix', '[]')
      insert.run(SECOND_SESSION_ID, '# AGENTS.md instructions cleanup', '[]')
      insert.run(THIRD_SESSION_ID, '<system-reminder>release</system-reminder>', '[]')
    } finally {
      db.close()
    }

    const renamed = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath: transcriptPaths[0]! },
      { agent: 'antigravity', sessionId: SECOND_SESSION_ID, transcriptPath: transcriptPaths[1]! },
      { agent: 'antigravity', sessionId: THIRD_SESSION_ID, transcriptPath: transcriptPaths[2]! }
    ])
    expect(renamed.titles).toEqual([
      {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Remote Login Timeout Fix',
        kind: 'named'
      },
      {
        agent: 'antigravity',
        sessionId: SECOND_SESSION_ID,
        title: '# AGENTS.md instructions cleanup',
        kind: 'named'
      },
      {
        agent: 'antigravity',
        sessionId: THIRD_SESSION_ID,
        title: '<system-reminder>release</system-reminder>',
        kind: 'named'
      }
    ])
  })

  it('reads the picker name for an id-only request whose transcript path comes from the title cache', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-cached-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const [transcriptPath] = await writeAgyTranscripts(agyHome, [
      [SESSION_ID, 'Investigate login timeout on remote hosts']
    ])
    const db = new Database(join(agyHome, 'conversation_summaries.db'))
    try {
      db.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_uris TEXT NOT NULL)'
      )
      db.prepare(
        'INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES (?, ?, ?)'
      ).run(SESSION_ID, 'Remote Login Timeout Fix', '[]')
    } finally {
      db.close()
    }
    const entries = new Map<string, CachedAiVaultSessionTitle>()
    const cache: AiVaultSessionTitleCache = {
      get: (request) => entries.get(`${request.agent}\0${request.sessionId}`) ?? null,
      set: (title) => entries.set(`${title.agent}\0${title.sessionId}`, title)
    }
    entries.set(`${'antigravity'}\0${SESSION_ID}`, {
      agent: 'antigravity',
      sessionId: SESSION_ID,
      title: 'Investigate login timeout on remote hosts',
      transcriptPath
    })

    const resolved = await readAiVaultSessionTitlesFromFiles(
      [{ agent: 'antigravity', sessionId: SESSION_ID }],
      { cache }
    )
    expect(resolved.titles).toEqual([
      {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Remote Login Timeout Fix',
        kind: 'named'
      }
    ])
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
