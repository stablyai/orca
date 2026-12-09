import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { extractAgentProviderSession } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { terminalTabSchema } from '../../../shared/workspace-session/workspace-session-tab-schemas'
import { antigravityMetadataCachePathFromTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readAiVaultSessionTitlesFromFiles } from './session-title-file-reader'

const SESSION_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'
let root: string | undefined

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

  it('prefers conversation_summaries.db title over stale or missing conversation_metadata.json', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-db-title-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const logsDir = join(agyHome, 'brain', SESSION_ID, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const transcriptPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(
      transcriptPath,
      `${JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Initial prompt fallback</USER_REQUEST>',
        created_at: '2026-12-01T10:00:00.000Z'
      })}\n`
    )

    const dbPath = join(agyHome, 'conversation_summaries.db')
    const db = new Database(dbPath)
    try {
      db.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)'
      )
      db.prepare('INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)').run(
        SESSION_ID,
        'Title From SQLite Only'
      )
    } finally {
      db.close()
    }

    const dbOnly = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(dbOnly.titles[0]).toMatchObject({ title: 'Title From SQLite Only', kind: 'named' })

    const cacheDir = join(agyHome, 'cache')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      join(cacheDir, 'conversation_metadata.json'),
      JSON.stringify({
        conversations: {
          [SESSION_ID]: { summary: { ID: SESSION_ID, Title: 'Stale Cache Title' } }
        }
      })
    )

    const db2 = new Database(dbPath)
    try {
      db2.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?').run(
        'Renamed In Agy F2',
        SESSION_ID
      )
    } finally {
      db2.close()
    }
    await utimes(dbPath, new Date(Date.now() + 1000), new Date(Date.now() + 1000))

    const renamed = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(renamed.titles[0]).toMatchObject({ title: 'Renamed In Agy F2', kind: 'named' })

    const db3 = new Database(dbPath)
    try {
      db3.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?').run(
        '   ',
        SESSION_ID
      )
    } finally {
      db3.close()
    }
    await utimes(dbPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000))

    const emptyDbTitle = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(emptyDbTitle.titles[0]).toMatchObject({ title: 'Stale Cache Title', kind: 'named' })
  })

  it('falls back silently to conversation_metadata.json when conversation_summaries.db is corrupt', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-corrupt-db-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const logsDir = join(agyHome, 'brain', SESSION_ID, '.system_generated', 'logs')
    const cacheDir = join(agyHome, 'cache')
    await mkdir(logsDir, { recursive: true })
    await mkdir(cacheDir, { recursive: true })
    const transcriptPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(transcriptPath, '')
    await writeFile(
      join(cacheDir, 'conversation_metadata.json'),
      JSON.stringify({
        conversations: {
          [SESSION_ID]: { summary: { ID: SESSION_ID, Title: 'Cached JSON Title' } }
        }
      })
    )
    await writeFile(join(agyHome, 'conversation_summaries.db'), 'not-a-sqlite-database')

    const result = await readAiVaultSessionTitlesFromFiles([
      { agent: 'antigravity', sessionId: SESSION_ID, transcriptPath }
    ])
    expect(result.titles).toEqual([
      {
        agent: 'antigravity',
        sessionId: SESSION_ID,
        title: 'Cached JSON Title',
        kind: 'named'
      }
    ])
  })
})
