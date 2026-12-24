import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import type { PersistedSessionParseCacheEntry } from '../../parse-cache/session-parse-cache-store'
import { createDroidSessionResumeState } from './session-scanner-droid-parser'

describe('session-scanner-droid-parser', () => {
  it('skips user_only and llm_only Droid messages when deriving title, message count, and previews', async () => {
    const state = createDroidSessionResumeState({
      path: '/tmp/droid-session/s1.jsonl',
      mtimeMs: 1784109600000,
      modifiedAt: '2026-11-26T22:31:00.000Z'
    })
    const lines = [
      { type: 'session_start', id: 's1', cwd: '/w' },
      {
        type: 'message',
        id: 'hook-1',
        timestamp: '2026-11-26T22:30:57.000Z',
        message: {
          role: 'user',
          content: [],
          visibility: 'user_only',
          hookEventName: 'SessionStart'
        }
      },
      {
        type: 'message',
        id: 'notice-1',
        timestamp: '2026-11-26T22:30:58.000Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'No active subscription found.' }],
          visibility: 'user_only',
          systemNotice: true
        }
      },
      {
        type: 'message',
        id: 'context-u1',
        timestamp: '2026-11-26T22:30:59.000Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>tools</system-reminder>' }],
          visibility: 'llm_only'
        }
      },
      {
        type: 'message',
        id: 'u1',
        timestamp: '2026-11-26T22:31:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'show the folder' }] }
      },
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-11-26T22:31:01.000Z',
        message: {
          role: 'assistant',
          modelId: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'Let me check.' }]
        }
      }
    ]
    for (const record of lines) {
      state.consumeLine(JSON.stringify(record))
    }

    const session = await state.finalize('darwin')
    expect(session?.title).toBe('show the folder')
    expect(session?.messageCount).toBe(2)
    expect(session?.previewMessages).toEqual([
      { role: 'user', text: 'show the folder', timestamp: '2026-11-26T22:31:00.000Z' },
      { role: 'assistant', text: 'Let me check.', timestamp: '2026-11-26T22:31:01.000Z' }
    ])
  })

  it('reparses cached Droid rows once so counted user_only/llm_only messages drop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-droid-visibility-'))
    try {
      const cachePath = join(root, 'parse-cache.sqlite')
      const state = createDroidSessionResumeState({
        path: '/tmp/droid-session/s1.jsonl',
        mtimeMs: 1,
        modifiedAt: '2026-11-26T22:31:00.000Z'
      })
      state.consumeLine(JSON.stringify({ type: 'session_start', id: 's1', cwd: '/w' }))
      state.consumeLine(
        JSON.stringify({
          type: 'message',
          id: 'u1',
          message: { role: 'user', content: [{ type: 'text', text: 'show the folder' }] }
        })
      )
      const droid = await state.finalize('darwin')
      const entry = (session: typeof droid): PersistedSessionParseCacheEntry => ({
        mtimeMs: 1,
        sizeBytes: 1,
        platform: 'darwin',
        session
      })
      const writeRows = (): void => {
        const cache = new SessionParseCacheDatabase(cachePath)
        cache.write(
          [
            ['/droid.jsonl', entry(droid)],
            ['/claude.jsonl', entry(droid && { ...droid, agent: 'claude' })]
          ],
          1
        )
        cache.close()
      }
      const cachedPaths = (): string[] => {
        const cache = new SessionParseCacheDatabase(cachePath)
        try {
          return ['/droid.jsonl', '/claude.jsonl'].filter((path) => cache.read(path))
        } finally {
          cache.close()
        }
      }
      writeRows()
      const raw = new Database(cachePath)
      raw.prepare("DELETE FROM meta WHERE key = 'droid_visibility_rows_version'").run()
      raw.close()

      expect(cachedPaths()).toEqual(['/claude.jsonl'])
      writeRows()
      expect(cachedPaths()).toEqual(['/droid.jsonl', '/claude.jsonl'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
