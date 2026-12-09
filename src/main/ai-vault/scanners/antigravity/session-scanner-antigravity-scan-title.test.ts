import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { FileWithMtime, SessionFileDiscovery } from '../../session-scanner-types'
import { withAntigravityWorkspaceScan } from './antigravity-workspace-scan'
import { parseAntigravitySessionFile } from './session-scanner-antigravity-parser'
import {
  readAntigravityMetadataTitles,
  withAntigravityMetadataTitles
} from './session-scanner-antigravity-title-index'

const SESSION_DB = '11111111-1111-4111-8111-111111111111'
const SESSION_JSON = '22222222-2222-4222-8222-222222222222'
const SESSION_PROMPT = '33333333-3333-4333-8333-333333333333'

async function createTranscript(
  agyHome: string,
  sessionId: string,
  promptText: string
): Promise<string> {
  const logsDir = join(agyHome, 'brain', sessionId, '.system_generated', 'logs')
  await mkdir(logsDir, { recursive: true })
  const transcriptPath = join(logsDir, 'transcript_full.jsonl')
  await writeFile(
    transcriptPath,
    `${JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: promptText,
      created_at: '2026-04-01T10:00:00.000Z'
    })}\n`
  )
  return transcriptPath
}

describe('Antigravity scan title precedence and abort cache safety', () => {
  let root: string | null = null

  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true })
      root = null
    }
  })

  it('does not cache aborted metadata/db title reads', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-abort-cache-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const cacheDir = join(agyHome, 'cache')
    await mkdir(cacheDir, { recursive: true })
    const metadataPath = join(cacheDir, 'conversation_metadata.json')
    const dbPath = join(agyHome, 'conversation_summaries.db')
    const db = new Database(dbPath)
    try {
      db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)')
      db.prepare('INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)').run(
        SESSION_DB,
        'Renamed In Agy F2'
      )
    } finally {
      db.close()
    }

    const aborted = new AbortController()
    aborted.abort()

    await withAntigravityMetadataTitles(async () => {
      const first = await readAntigravityMetadataTitles(metadataPath, aborted.signal)
      expect(first.get(SESSION_DB)).toBeUndefined()

      const second = await readAntigravityMetadataTitles(metadataPath)
      expect(second.get(SESSION_DB)).toBe('Renamed In Agy F2')
    })
  })

  it('applies conversation_summaries.db > conversation_metadata.json > opening prompt during scan enrich', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-scan-title-'))
    const agyHome = join(root, '.gemini', 'antigravity-cli')
    const cacheDir = join(agyHome, 'cache')
    await mkdir(cacheDir, { recursive: true })

    const dbTranscript = await createTranscript(agyHome, SESSION_DB, 'Opening prompt DB')
    const jsonTranscript = await createTranscript(agyHome, SESSION_JSON, 'Opening prompt JSON')
    const promptTranscript = await createTranscript(
      agyHome,
      SESSION_PROMPT,
      'Opening prompt fallback'
    )

    await writeFile(
      join(cacheDir, 'conversation_metadata.json'),
      JSON.stringify({
        conversations: {
          [SESSION_DB]: { summary: { ID: SESSION_DB, Title: 'Stale JSON Title' } },
          [SESSION_JSON]: { summary: { ID: SESSION_JSON, Title: 'Fresh JSON Title' } }
        }
      })
    )

    const db = new Database(join(agyHome, 'conversation_summaries.db'))
    try {
      db.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspaces TEXT)'
      )
      const insert = db.prepare(
        'INSERT INTO conversation_summaries (conversation_id, title, workspaces) VALUES (?, ?, ?)'
      )
      insert.run(SESSION_DB, 'Renamed In SQLite', '[]')
      insert.run(SESSION_JSON, '   ', '[]')
    } finally {
      db.close()
    }

    const files: FileWithMtime[] = await Promise.all(
      [dbTranscript, jsonTranscript, promptTranscript].map(async (path) => {
        const fileStat = await stat(path)
        return {
          path,
          mtimeMs: fileStat.mtimeMs,
          modifiedAt: fileStat.mtime.toISOString()
        }
      })
    )
    const discoveries: SessionFileDiscovery[] = [
      {
        agent: 'antigravity',
        rootDir: join(agyHome, 'brain'),
        files
      }
    ]

    const enrichedTitles = await withAntigravityWorkspaceScan({ discoveries }, async ({ resolver }) => {
      const results = new Map<string, string | null>()
      for (const file of files) {
        const parsed = await parseAntigravitySessionFile(file, process.platform)
        expect(parsed).not.toBeNull()
        const enriched = await resolver.enrich(parsed!, agyHome)
        results.set(enriched.sessionId, enriched.title)
      }
      return results
    })

    expect(enrichedTitles.get(SESSION_DB)).toBe('Renamed In SQLite')
    expect(enrichedTitles.get(SESSION_JSON)).toBe('Fresh JSON Title')
    expect(enrichedTitles.get(SESSION_PROMPT)).toBe('Opening prompt fallback')
  })
})
