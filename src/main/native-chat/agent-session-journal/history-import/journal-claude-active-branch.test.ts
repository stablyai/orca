import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ClaudeTranscriptChangedError,
  readClaudeActiveBranch
} from './journal-claude-active-branch'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RECORD_BYTES
} from './journal-transcript-import-limits'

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
const compact = (uuid: string, logicalParentUuid: string, extra = {}) => ({
  ...base,
  type: 'system',
  subtype: 'compact_boundary',
  uuid,
  logicalParentUuid,
  ...extra
})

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

  it('keeps ancestry across multiple compactions on a rewound branch', async () => {
    const filePath = transcript([
      user('start', null),
      assistant('common', 'start'),
      user('abandoned', 'common'),
      assistant('old-tip', 'abandoned'),
      user('rewound', 'common'),
      assistant('first-tip', 'rewound'),
      compact('first-compact', 'first-tip', { parentUuid: null }),
      user('between', 'first-compact'),
      assistant('second-tip', 'between'),
      compact('second-compact', 'second-tip'),
      user('after', 'second-compact'),
      assistant('new-tip', 'after'),
      compact('explicit-parent', 'old-tip', { parentUuid: 'new-tip' }),
      user('latest', 'explicit-parent')
    ])
    expect(await branch(filePath)).toEqual([
      'start',
      'common',
      'rewound',
      'first-tip',
      'between',
      'second-tip',
      'after',
      'new-tip',
      'latest'
    ])
  })

  it('follows the original ancestry through a preserved segment without duplicating it', async () => {
    const rows = [
      user('start', null),
      assistant('before-keep', 'start'),
      user('kept-user', 'before-keep'),
      assistant('kept-assistant', 'kept-user'),
      compact('boundary', 'kept-assistant', {
        parentUuid: null,
        compactMetadata: {
          preservedMessages: { anchorUuid: 'summary', uuids: ['kept-user', 'kept-assistant'] }
        }
      }),
      user('summary', 'boundary', 'summary', { isCompactSummary: true })
    ]
    const kept = ['start', 'before-keep', 'kept-user', 'kept-assistant']
    expect(await branch(transcript(rows))).toEqual(kept)
    expect(await branch(transcript([...rows, user('after', 'summary')]))).toEqual([
      ...kept,
      'after'
    ])
  })

  it('retains earlier preserved history when a later compaction supplies a logical parent', async () => {
    const earlier = [
      user('kept-user', null),
      assistant('kept-assistant', 'kept-user'),
      {
        ...base,
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'first-boundary',
        parentUuid: null,
        compactMetadata: {
          preservedSegment: {
            headUuid: 'kept-user',
            tailUuid: 'kept-assistant',
            anchorUuid: 'summary'
          }
        }
      },
      user('summary', 'first-boundary'),
      user('middle', 'summary')
    ]
    const retained = ['summary', 'kept-user', 'kept-assistant']
    expect(await branch(transcript([...earlier, compact('second-boundary', 'middle')]))).toEqual([
      ...retained,
      'middle'
    ])

    const filePath = transcript([
      ...earlier,
      compact('second-boundary', 'middle', {
        compactMetadata: { preservedMessages: { anchorUuid: 'second-summary', uuids: ['middle'] } }
      }),
      user('second-summary', 'second-boundary', 'summary', { isCompactSummary: true }),
      user('last', 'second-summary')
    ])
    expect(await branch(filePath)).toEqual([...retained, 'middle', 'last'])
  })

  it('rejects a cyclic logical ancestry instead of returning a partial branch', async () => {
    const filePath = transcript([
      compact('boundary', 'ancestor'),
      user('ancestor', 'boundary'),
      assistant('tip', 'ancestor')
    ])
    await expect(branch(filePath)).rejects.toThrow('incomplete compaction history')
  })

  it('imports recent history when a compaction points to an oversized skipped row', async () => {
    const first = user('first', null)
    const large = user('large', 'first', 'x'.repeat(MAX_LEGACY_IMPORT_RECORD_BYTES + 1))
    const boundary = compact('boundary', 'large', { parentUuid: null })
    const recent = user('recent', 'boundary')

    expect(await branch(transcript([first, large, boundary, recent]))).toEqual(['recent'])
    await expect(branch(transcript([first, boundary, recent]))).rejects.toThrow(
      'incomplete compaction history'
    )
  })

  it('replays noncontiguous preserved messages in their original ancestry order', async () => {
    const filePath = transcript([
      user('first', null),
      user('keep', 'first'),
      user('middle', 'keep'),
      user('tip', 'middle'),
      compact('b1', 'tip', {
        parentUuid: null,
        compactMetadata: { preservedMessages: { anchorUuid: 's1', uuids: ['keep', 'tip'] } }
      }),
      user('s1', 'b1', 'summary', { isCompactSummary: true }),
      user('recent', 's1')
    ])
    expect(await branch(filePath)).toEqual(['first', 'keep', 'middle', 'tip', 'recent'])
  })

  describe.each([
    {
      format: 'preservedMessages',
      compactMetadata: { preservedMessages: { anchorUuid: 'summary', uuids: ['keep', 'tip'] } }
    },
    {
      format: 'preservedSegment',
      compactMetadata: {
        preservedSegment: { anchorUuid: 'summary', headUuid: 'keep', tailUuid: 'tip' }
      }
    }
  ])('compaction with $format', ({ compactMetadata }) => {
    it('selects a newly compacted rewind even before the next turn arrives', async () => {
      const filePath = transcript([
        user('first', null),
        user('keep', 'first'),
        user('tip', 'keep'),
        user('abandoned', 'first'),
        user('old-tip', 'abandoned'),
        compact('boundary', 'tip', { parentUuid: null, compactMetadata }),
        user('summary', 'boundary', 'summary', { isCompactSummary: true })
      ])
      expect(await branch(filePath)).toEqual(['first', 'keep', 'tip'])
    })

    it('restores only the active ancestry when a turn rewinds into the preserved segment', async () => {
      const rows = [
        user('first', null),
        user('keep', 'first'),
        user('tip', 'keep'),
        user('compressed', 'tip'),
        compact('boundary', 'compressed', { parentUuid: null, compactMetadata }),
        user('summary', 'boundary', 'summary', { isCompactSummary: true })
      ]
      expect(await branch(transcript([...rows, user('replacement', 'keep')]))).toEqual([
        'first',
        'keep',
        'replacement'
      ])
      expect(await branch(transcript([...rows, user('recent', 'summary')]))).toEqual([
        'first',
        'keep',
        'tip',
        'compressed',
        'recent'
      ])
    })
  })

  it('rejects a broken final compaction before a new turn can identify the branch', async () => {
    const filePath = transcript([
      user('earlier-branch', null),
      compact('boundary', 'missing-ancestor')
    ])
    await expect(branch(filePath)).rejects.toThrow('incomplete compaction history')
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
