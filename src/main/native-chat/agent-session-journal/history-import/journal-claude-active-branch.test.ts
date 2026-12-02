import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ClaudeTranscriptChangedError,
  readClaudeActiveBranch
} from './journal-claude-active-branch'
import { LEGACY_IMPORT_BLOCK_LIMITS } from './journal-transcript-import-limits'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function transcript(rows: Record<string, unknown>[], eol = '\n'): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-branch-'))
  dirs.push(dir)
  const filePath = join(dir, 'session-1.jsonl')
  writeFileSync(filePath, rows.map((row) => JSON.stringify(row) + eol).join(''))
  return filePath
}

const base = { sessionId: 'session-1', cwd: '/work' }
const user = (uuid: string, parentUuid: string | null, content: unknown = uuid, extra = {}) => ({
  ...base,
  type: 'user',
  uuid,
  parentUuid,
  message: { role: 'user', content },
  ...extra
})
const assistant = (
  uuid: string,
  parentUuid: string | null,
  id = uuid,
  content: unknown = uuid
) => ({
  ...base,
  type: 'assistant',
  uuid,
  parentUuid,
  message: {
    id,
    role: 'assistant',
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content
  }
})
const toolUse = (id: string) => [{ type: 'tool_use', id, name: 'Bash', input: { command: id } }]
const toolResult = (id: string) => [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]

async function branch(filePath: string, check?: () => void) {
  const read = await readClaudeActiveBranch(
    { filePath, agent: 'claude', sessionId: 'session-1', limits: LEGACY_IMPORT_BLOCK_LIMITS },
    check
  )
  return read.items.map((item) => ('uuid' in item.identity ? item.identity.uuid : null))
}

describe('readClaudeActiveBranch', () => {
  it('follows the resumed branch past rewinds, sidechains, progress rows and team rows', async () => {
    const filePath = transcript([
      user('u1', null),
      assistant('a1', 'u1'),
      user('u2', 'a1'),
      assistant('a2', 'u2'),
      // Rewound to a1 and asked again.
      user('u2b', 'a1'),
      assistant('a2b', 'u2b'),
      { ...assistant('side', 'a2b'), isSidechain: true },
      { ...assistant('team', 'a2b'), teamName: 'crew' },
      { ...base, type: 'progress', uuid: 'p1', parentUuid: 'a2' },
      // A command reply after the last turn is still shown.
      {
        ...base,
        type: 'system',
        subtype: 'local_command',
        commandRun: { command: 'recap' },
        uuid: 'cmd',
        parentUuid: 'a2b',
        content: '<local-command-stdout>done</local-command-stdout>'
      }
    ])
    expect(await branch(filePath)).toEqual(['u1', 'a1', 'u2b', 'a2b', 'cmd'])
  })

  it('relinks preserved compaction segments and messages as Claude does on resume', async () => {
    const boundary = (uuid: string, compactMetadata: Record<string, unknown>) => ({
      ...base,
      type: 'system',
      subtype: 'compact_boundary',
      uuid,
      parentUuid: null,
      compactMetadata
    })
    const segment = transcript([
      user('u1', null),
      assistant('a1', 'u1'),
      user('u2', 'a1'),
      assistant('a2', 'u2'),
      boundary('b1', { preservedSegment: { headUuid: 'u2', anchorUuid: 's1', tailUuid: 'a2' } }),
      user('s1', 'b1', 'summary'),
      user('u3', 's1'),
      assistant('a3', 'u3')
    ])
    expect(await branch(segment)).toEqual(['s1', 'u2', 'a2', 'u3', 'a3'])
    // A segment whose tail row is missing leaves the post-compaction chain intact.
    const torn = transcript([
      user('u2', null),
      boundary('b1', { preservedSegment: { headUuid: 'u2', anchorUuid: 's1', tailUuid: 'gone' } }),
      user('s1', 'b1', 'summary'),
      user('u3', 's1'),
      assistant('a3', 'u3')
    ])
    expect(await branch(torn)).toEqual(['s1', 'u3', 'a3'])
    const messages = transcript([
      user('u1', null),
      assistant('a1', 'u1'),
      boundary('b1', { preservedMessages: { anchorUuid: 's1', uuids: ['u1', 'a1'] } }),
      user('s1', 'b1', 'summary'),
      user('u2', 's1'),
      assistant('a2', 'u2')
    ])
    expect(await branch(messages)).toEqual(['s1', 'u1', 'a1', 'u2', 'a2'])
  })

  it('recovers parallel tool-call fragments and their results off the resumed chain', async () => {
    const filePath = transcript([
      user('u1', null),
      assistant('f1', 'u1', 'm1', 'thinking about it'),
      assistant('f2', 'f1', 'm1', toolUse('t1')),
      assistant('f3', 'f1', 'm1', toolUse('t2')),
      user('r1', 'f2', toolResult('t1')),
      user('r2', 'f3', toolResult('t2')),
      assistant('a2', 'r2')
    ])
    expect(await branch(filePath)).toEqual(['u1', 'f1', 'f3', 'f2', 'r1', 'r2', 'a2'])
    // A result Claude parents elsewhere still answers its fragment's call through its source.
    const linked = transcript([
      user('u1', null),
      assistant('f1', 'u1', 'm1', toolUse('t1')),
      assistant('f2', 'u1', 'm1', toolUse('t2')),
      user('r1', 'u1', toolResult('t1'), { sourceToolAssistantUUID: 'f1' }),
      user('r2', 'f2', toolResult('t2')),
      assistant('a2', 'r2')
    ])
    expect(await branch(linked)).toEqual(['u1', 'f2', 'f1', 'r1', 'r2', 'a2'])
  })

  it('frames CRLF and multibyte rows across read pages and skips torn or oversized rows', async () => {
    const long = '🙂'.repeat(200_000)
    const filePath = transcript([user('u1', null, long), assistant('a1', 'u1')], '\r\n')
    appendFileSync(filePath, `${'x'.repeat(17 * 1024 * 1024)}\n{"type":"user","uuid":"torn"`)
    const read = await readClaudeActiveBranch({
      filePath,
      agent: 'claude',
      sessionId: 'session-1',
      limits: { inlineHeadBytes: 4 * 1024 * 1024 }
    })
    expect(read.items.map((item) => item.body)).toMatchObject([
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: long }] },
      { kind: 'message', role: 'assistant' }
    ])
    expect(read).toMatchObject({ sourceEmpty: false, sessionId: 'session-1', cwd: '/work' })
  })

  it('keeps reading through appends but refuses a file truncated under it', async () => {
    const rows = [user('u1', null), assistant('a1', 'u1')]
    const appended = transcript(rows)
    let appends = 0
    const append = () => {
      if (appends++ === 0) {
        appendFileSync(appended, `${JSON.stringify(user('u2', 'a1'))}\n`)
      }
    }
    expect(await branch(appended, append)).toEqual(['u1', 'a1'])

    const truncated = transcript(rows)
    await expect(branch(truncated, () => truncateSync(truncated, 10))).rejects.toBeInstanceOf(
      ClaudeTranscriptChangedError
    )
  })
})
