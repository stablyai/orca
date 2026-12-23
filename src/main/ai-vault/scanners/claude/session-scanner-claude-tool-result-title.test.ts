import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import { createClaudeSessionResumeState } from './session-scanner-primary-parsers'

const FILE = {
  path: '/tmp/project/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl',
  mtimeMs: 0,
  modifiedAt: '2026-10-29T11:38:20.000Z'
}

function userTurn(content: unknown[]): string {
  return JSON.stringify({
    type: 'user',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    cwd: '/tmp/project',
    timestamp: '2026-10-29T11:38:12.000Z',
    message: { role: 'user', content }
  })
}

const IMAGE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
const TOOL_RESULT = { type: 'tool_result', tool_use_id: 'toolu_1', content: 'const secret = 1' }

async function sessionOf(lines: string[]) {
  const state = createClaudeSessionResumeState(FILE)
  for (const line of lines) {
    state.consumeLine(line)
  }
  return state.finalize('darwin')
}

// Claude Code writes tool results as user turns; their output is not the user's words.
describe('Claude session title with tool results', () => {
  it.each([
    {
      name: 'an image-only turn then a tool result',
      lines: [[IMAGE], [TOOL_RESULT]],
      title: 'Claude aaaaaaaa'
    },
    {
      name: 'a tool result before the next prompt',
      lines: [[IMAGE], [TOOL_RESULT], [{ type: 'text', text: 'now fix it' }]],
      title: 'now fix it'
    },
    {
      name: 'a slash command then a tool result',
      lines: [
        [
          {
            type: 'text',
            text: '<command-name>/ref-oss</command-name>\n<command-args>ghostty tabs</command-args>'
          }
        ],
        [TOOL_RESULT]
      ],
      title: '/ref-oss ghostty tabs'
    },
    {
      name: 'a turn mixing a tool result with text',
      lines: [[TOOL_RESULT, { type: 'text', text: 'looks good, ship it' }]],
      title: 'looks good, ship it'
    }
  ])('skips tool output for $name', async ({ lines, title }) => {
    expect((await sessionOf(lines.map(userTurn)))?.title).toBe(title)
  })

  it('reparses cached rows that tool output could have titled once on upgrade', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-claude-tool-title-'))
    try {
      const cachePath = join(root, 'parse-cache.sqlite')
      const fallback = await sessionOf([userTurn([{ type: 'text', text: 'fix it' }])])
      const named = await sessionOf([
        userTurn([{ type: 'text', text: 'fix it' }]),
        JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the parser' })
      ])
      const cache = new SessionParseCacheDatabase(cachePath)
      cache.write(
        [
          ['/fallback.jsonl', { mtimeMs: 1, sizeBytes: 1, platform: 'darwin', session: fallback }],
          ['/named.jsonl', { mtimeMs: 1, sizeBytes: 1, platform: 'darwin', session: named }],
          [
            '/droid.jsonl',
            {
              mtimeMs: 1,
              sizeBytes: 1,
              platform: 'darwin',
              session: fallback && { ...fallback, agent: 'droid' }
            }
          ]
        ],
        1
      )
      cache.close()
      const raw = new Database(cachePath)
      raw.prepare("DELETE FROM meta WHERE key = 'tool_result_title_rows_version'").run()
      raw.close()

      const repaired = new SessionParseCacheDatabase(cachePath)
      try {
        expect(repaired.read('/fallback.jsonl')).toBeUndefined()
        expect(repaired.read('/droid.jsonl')).toBeUndefined()
        expect(repaired.read('/named.jsonl')?.session?.title).toBe('Fix the parser')
      } finally {
        repaired.close()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
