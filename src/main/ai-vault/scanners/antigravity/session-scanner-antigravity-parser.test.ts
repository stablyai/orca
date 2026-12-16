import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import type { PersistedSessionParseCacheEntry } from '../../parse-cache/session-parse-cache-store'
import { antigravityHistoryPromptHash } from './antigravity-history-prompt'
import { parseAntigravitySessionContent } from './session-scanner-antigravity-parser'

const SESSION_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'
const FILE = {
  path: `/home/ada/.gemini/antigravity-cli/brain/${SESSION_ID}/.system_generated/logs/transcript_full.jsonl`,
  mtimeMs: 1,
  modifiedAt: '2026-12-01T10:05:00.000Z'
}

function step(record: Record<string, unknown>): string {
  return JSON.stringify(record)
}

describe('Antigravity session scanner parser', () => {
  it('strips leading Orca context blocks from user titles and previews', async () => {
    const rawOpening =
      '<orca_context>mentioned /repo/auth.ts</orca_context>\n\nInvestigate login timeout'
    const lines = [
      step({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>${rawOpening}</USER_REQUEST>`,
        created_at: '2026-12-01T10:00:00.000Z'
      }),
      step({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Checking auth timeout handling.',
        created_at: '2026-12-01T10:00:05.000Z'
      })
    ]

    const session = await parseAntigravitySessionContent(FILE, lines.join('\n'), 'linux')
    expect(session).not.toBeNull()
    expect(session?.title).toBe('Investigate login timeout')
    expect(session?.previewMessages[0]?.text).toBe('Investigate login timeout')
    expect(session?.messageCount).toBe(2)
    expect(session?.antigravityOpeningPrompt).toEqual({
      hash: antigravityHistoryPromptHash(rawOpening),
      timestamp: '2026-12-01T10:00:00.000Z'
    })
  })

  it('skips pure Orca context user turns so the next real prompt seeds title and count', async () => {
    const lines = [
      step({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>[Orca: workspace context updated for this session]</USER_REQUEST>',
        created_at: '2026-12-01T10:00:00.000Z'
      }),
      step({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Refactor retry backoff</USER_REQUEST>',
        created_at: '2026-12-01T10:00:10.000Z'
      })
    ]

    const session = await parseAntigravitySessionContent(FILE, lines.join('\n'), 'linux')
    expect(session).not.toBeNull()
    expect(session?.title).toBe('Refactor retry backoff')
    expect(session?.previewMessages).toHaveLength(1)
    expect(session?.previewMessages[0]?.text).toBe('Refactor retry backoff')
    expect(session?.messageCount).toBe(1)
  })

  it('cuts echoed user turns from assistant previews and skips replies that were only an echo', async () => {
    const echo = [
      'user',
      '<USER_REQUEST>',
      'Check the deploy.',
      '</USER_REQUEST>',
      '<ADDITIONAL_METADATA>',
      'The current local time is: 09:00',
      '</ADDITIONAL_METADATA>'
    ].join('\n')
    const lines = [
      step({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: `Deploy is green.\n${echo}`,
        created_at: '2026-12-01T10:00:05.000Z'
      }),
      step({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: echo,
        created_at: '2026-12-01T10:00:10.000Z'
      })
    ]

    const session = await parseAntigravitySessionContent(FILE, lines.join('\n'), 'linux')
    expect(session?.previewMessages.map((message) => message.text)).toEqual(['Deploy is green.'])
    expect(session?.messageCount).toBe(1)
  })

  it('reparses Antigravity rows cached before Orca context stripping once on upgrade', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-antigravity-context-'))
    try {
      const cachePath = join(root, 'parse-cache.sqlite')
      const session = await parseAntigravitySessionContent(
        FILE,
        step({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: '<USER_REQUEST>Refactor retry backoff</USER_REQUEST>',
          created_at: '2026-12-01T10:00:00.000Z'
        }),
        'linux'
      )
      if (!session) {
        throw new Error('expected a parsed session')
      }
      const stale = { ...session, title: '<orca_context>mentioned /repo/auth.ts</orca_context>' }
      const row = (cached: AiVaultSession): PersistedSessionParseCacheEntry => ({
        mtimeMs: 1,
        sizeBytes: 1,
        platform: 'linux',
        session: cached
      })
      const cache = new SessionParseCacheDatabase(cachePath)
      cache.write(
        [
          ['/antigravity.jsonl', row(stale)],
          ['/claude.jsonl', row({ ...stale, agent: 'claude' })]
        ],
        1
      )
      cache.close()
      const raw = new Database(cachePath)
      raw.prepare("DELETE FROM meta WHERE key = 'antigravity_orca_context_rows_version'").run()
      raw.close()

      const repaired = new SessionParseCacheDatabase(cachePath)
      try {
        expect(repaired.read('/antigravity.jsonl')).toBeUndefined()
        expect(repaired.read('/claude.jsonl')?.session?.agent).toBe('claude')
        repaired.write([['/antigravity.jsonl', row(session)]], 1)
      } finally {
        repaired.close()
      }

      const reopened = new SessionParseCacheDatabase(cachePath)
      try {
        expect(reopened.read('/antigravity.jsonl')?.session?.title).toBe('Refactor retry backoff')
      } finally {
        reopened.close()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
