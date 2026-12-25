import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseAntigravityContextRead } from '../../foreign-sqlite-readers/antigravity-context-result'
import { readAntigravityContext } from '../../foreign-sqlite-readers/readers/antigravity-context'
import SyncDatabase from '../../sqlite/sync-database'
import { antigravityConversationDbPath } from '../antigravity-brain-paths'
import { decodeAntigravityContextSnapshot as decode } from './antigravity-context-snapshot'

function varint(value: number): number[] {
  return value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)]
}

function field(key: number, value: number | string | Buffer): Buffer {
  if (typeof value === 'number') {
    return Buffer.from([...varint(key * 8), ...varint(value)])
  }
  const bytes = Buffer.from(value)
  return Buffer.from([...varint(key * 8 + 2), ...varint(bytes.length), ...bytes])
}

function group(name: string, tokens: number, children: [string, number][] = []): Buffer {
  return field(
    1,
    Buffer.concat([
      field(1, name),
      field(4, tokens),
      ...children.map(([label, count]) =>
        field(5, Buffer.concat([field(1, label), field(3, count)]))
      )
    ])
  )
}

const counts = Buffer.concat([field(2, 6), field(5, 11), field(3, 5)])
function blob(
  groups?: Buffer,
  usage: Buffer = counts,
  windowTokens = 512000,
  model = field(21, 'model')
): Buffer {
  const context = Buffer.concat([
    field(1, 20),
    field(4, windowTokens),
    ...(groups ? [field(3, groups)] : [])
  ])
  return field(1, Buffer.concat([field(4, usage), field(9, field(10, context)), model]))
}

it('scales raw categories and aggregated message types by largest remainder before bounding children', () => {
  const groups = Buffer.concat([
    group('Chat Messages', 7, [
      ['1: USER_INPUT', 1],
      ['2: PLANNER_RESPONSE', 2],
      ['3: USER_INPUT', 2],
      ['4: GENERIC', 1],
      ['5: FUTURE', 1]
    ]),
    group(
      'Tools',
      11,
      Array.from({ length: 11 }, (_, i) => [`tool-${i}`, 1])
    ),
    group('MCP Tools', 1, [['MCP Tools', 1]]),
    group('Future', 1)
  ])
  const value = decode(blob(groups))
  expect(parseAntigravityContextRead(value)).toEqual(value)
  expect(value).toMatchObject({
    status: 'ok',
    input: 6,
    cacheRead: 11,
    total: 22,
    model: 'model',
    windowTokens: 512000,
    groups: [
      {
        id: 'messages',
        tokens: 6,
        children: [
          { id: 'user_messages', tokens: 2 },
          { id: 'assistant_messages', tokens: 2 },
          { id: 'other_steps', tokens: 2 }
        ]
      },
      { id: 'system_tools', tokens: 9, childrenRest: { count: 1, tokens: 1 } },
      { id: 'mcp_tools', tokens: 1 },
      { name: 'Future', tokens: 1 }
    ]
  })
  if (value.status !== 'ok' || !value.groups) {
    throw new Error('Missing groups')
  }
  expect(value.groups.reduce((sum, item) => sum + item.tokens, 0)).toBe(17)
  expect(value.groups[1].children?.map((c) => c.tokens)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
  expect(value.groups[2]).not.toHaveProperty('children')
  expect(value.groups[3]).not.toHaveProperty('id')
})

it('accepts a stripped breakdown and an omitted proto3 zero cache counter', () => {
  expect(
    decode(blob(undefined, Buffer.concat([field(2, 6), field(3, 5)]), 840000, field(19, 'other')))
  ).toEqual({
    status: 'ok',
    total: 11,
    input: 6,
    cacheRead: 0,
    model: 'other',
    windowTokens: 840000,
    groups: null
  })
})

it('rejects drift, missing required fields, and truncated wire data', () => {
  for (const bytes of [
    blob(group('Tools', 19)),
    blob(undefined, field(2, 1)),
    blob(undefined, field(3, 1)),
    blob(undefined, counts, 0),
    blob(undefined, counts, 10, Buffer.alloc(0)),
    field(1, field(4, counts)),
    blob().subarray(0, -1),
    blob(field(1, field(4, 20))),
    blob(
      field(
        1,
        Buffer.concat([field(1, 'Tools'), field(4, 20), field(5, field(1, 'missing count'))])
      )
    )
  ]) {
    expect(decode(bytes)).toEqual({ status: 'drift' })
  }
})

it('reads only the newest committed WAL row and skips missing or migrating stores', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-context-'))
  const path = join(dir, 'session.db')
  try {
    expect(antigravityConversationDbPath(join(dir, 'brain'), '../outside')).toBeNull()
    expect(antigravityConversationDbPath(join(dir, 'brain'), 'session')).toBe(
      join(dir, 'conversations', 'session.db')
    )
    expect(readAntigravityContext(path)).toEqual({ status: 'unavailable', missing: true })
    expect(existsSync(path)).toBe(false)
    const writer = new SyncDatabase(path)
    try {
      writer.exec(
        'PRAGMA journal_mode = WAL; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)'
      )
      expect(readAntigravityContext(path)).toEqual({ status: 'unavailable' })
      const insert = writer.prepare('INSERT INTO gen_metadata VALUES (?, ?)')
      insert.run(3, blob())
      insert.run(1, Buffer.from([0]))
      writer.exec('BEGIN')
      insert.run(4, Buffer.from([0]))
      expect(readAntigravityContext(path)).toMatchObject({ status: 'ok', total: 22 })
      writer.exec('COMMIT')
      expect(readAntigravityContext(path)).toEqual({ status: 'drift' })
      writeFileSync(`${path}.migrating`, '')
      expect(readAntigravityContext(path)).toEqual({ status: 'unavailable' })
    } finally {
      writer.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
