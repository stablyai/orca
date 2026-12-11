import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { mergeMeasuredCalls } from './merge-measured-calls'
import { decodeCalls } from './measured-calls'
import { readConversationDatabase } from './conversation-database'

function varint(value: number): Buffer {
  const bytes: number[] = []
  while (value >= 128) {
    bytes.push((value % 128) + 128)
    value = Math.floor(value / 128)
  }
  return Buffer.from([...bytes, value])
}

function field(key: number, value: number | Buffer | string): Buffer {
  if (typeof value === 'number') {
    return Buffer.concat([varint(key * 8), varint(value)])
  }
  const bytes = Buffer.from(value)
  return Buffer.concat([varint(key * 8 + 2), varint(bytes.length), bytes])
}

const usage = (id: string, input: number, output = 0) =>
  Buffer.concat([field(11, id), field(2, input), field(3, output)])
const retry = (key: number, call: Buffer) => field(key, field(2, call))

function readCalls(generation: Buffer | null, steps: Buffer[]) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-usage-'))
  try {
    const path = join(dir, 'sample.db')
    const db = new Database(path)
    try {
      db.exec('CREATE TABLE gen_metadata (data BLOB); CREATE TABLE steps (metadata BLOB)')
      if (generation) {
        db.prepare('INSERT INTO gen_metadata VALUES (?)').run(field(1, generation))
      }
      for (const step of steps) {
        db.prepare('INSERT INTO steps VALUES (?)').run(step)
      }
    } finally {
      db.close()
    }
    return readConversationDatabase(path, '2026-11-22T12:00:00Z')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function total(generation: Buffer | null, steps: Buffer[]): number {
  return readCalls(generation, steps).reduce((sum, call) => sum + call.totalTokens, 0)
}

it('counts a generation aggregate, its repeated attempts and a separate checkpoint exactly once', () => {
  const a = usage('a', 60)
  const b = usage('b', 40)
  expect(
    total(Buffer.concat([field(4, usage('b', 100)), retry(17, a), retry(17, b)]), [
      field(9, a),
      field(9, b),
      field(9, usage('checkpoint', 7))
    ])
  ).toBe(107)
})

it('retains a separately metered failed attempt when the successful step is repeated', () => {
  const success = usage('success', 4050, 375)
  expect(
    total(null, [
      Buffer.concat([field(9, success), retry(28, success), retry(28, usage('failed', 4000))])
    ])
  ).toBe(8425)
})

it('keeps both step responses when the generation lists only the equal-sized retry', () => {
  const success = usage('win', 4000)
  const failed = usage('fail', 4000)
  const steps = [Buffer.concat([field(9, success), retry(28, success), retry(28, failed)])]
  const generation = Buffer.concat([field(4, success), retry(17, failed)])

  expect(total(null, steps)).toBe(8000)
  expect(total(generation, steps)).toBe(8000)
})

it('lets a metered step supply the count when its generation recorded only the identity', () => {
  expect(total(field(4, field(11, 'same')), [field(9, usage('same', 40))])).toBe(40)
})

it('dates a generation using its matching step even when the database was modified later', () => {
  const call = usage('first', 40)
  const step = Buffer.concat([field(1, field(1, 1704067200)), field(9, call)])
  expect(readCalls(field(4, call), [step]).map((entry) => entry.timestamp)).toEqual([
    '2024-01-01T00:00:00.000Z'
  ])
})

it('keeps the aggregate identity when its tokens are split between attempts', () => {
  const summary = usage('aggregate', 100)
  const attempts = [retry(17, usage('a', 60)), retry(17, usage('b', 40))]
  expect(
    total(Buffer.concat([field(4, summary), ...attempts]), [
      field(9, summary),
      field(9, usage('checkpoint', 7))
    ])
  ).toBe(107)
})

it('matches an anonymous generation only once across tables', () => {
  const call = field(2, 40)
  expect(total(field(4, call), [field(9, call)])).toBe(40)
  expect(total(field(4, call), [field(9, call), field(9, call)])).toBe(80)
})

it('reserves explicit responses before matching anonymous steps and keeps retries on their own step', () => {
  const time = '2026-12-01T00:00:00Z'
  const step = (primary: Buffer, idx?: number, attempts: Buffer[] = []) =>
    decodeCalls(
      Buffer.concat([field(9, primary), ...attempts.map((item) => retry(28, item))]),
      false,
      time,
      idx
    )
  const sum = (layers: ReturnType<typeof step>[]) =>
    mergeMeasuredCalls(layers).reduce((n, call) => n + call.totalTokens, 0)
  const win = usage('win', 4050, 375)
  const fail = usage('fail', 4000)
  const [named] = step(usage('p1', 40))
  const [anonymous] = step(field(2, 40), 1)
  expect(
    sum([
      [{ ...named!, fileTimestamp: undefined }],
      [
        { ...anonymous!, fileTimestamp: undefined },
        { ...named!, stepIndex: 2, fileTimestamp: undefined }
      ]
    ])
  ).toBe(80)
  expect(
    sum([
      step(win, 1, [win, fail]),
      [...step(Buffer.concat([field(2, 4050), field(3, 375)]), 1), ...step(field(2, 4000), 2)]
    ])
  ).toBe(12425)
  expect(sum([step(usage('distinct-a', 100), 1), step(usage('distinct-b', 500), 1)])).toBe(600)
  const aggregate = usage('aggregate', 100)
  const generation = decodeCalls(
    field(
      1,
      Buffer.concat([field(4, aggregate), retry(17, usage('a', 60)), retry(17, usage('b', 40))])
    ),
    true,
    time
  )
  expect(sum([generation, [...step(aggregate, 1), ...step(field(2, 60), 2)]])).toBe(160)
  expect(sum([step(aggregate, 1), generation])).toBe(100)
})

it('retains a separately metered retry across generation and step records without losing aliases', () => {
  const win = usage('win', 4050, 375)
  const fail = usage('fail', 4000)
  const successfulStep = Buffer.concat([field(9, win), retry(28, win), retry(28, fail)])
  const primary = Buffer.concat([field(2, 4050), field(3, 375)])
  expect(
    total(Buffer.concat([field(4, primary), retry(17, fail), retry(17, win)]), [successfulStep])
  ).toBe(8425)
  expect(total(Buffer.concat([field(4, primary), retry(17, fail)]), [successfulStep])).toBe(8425)
  const linked = Buffer.concat([usage('a', 40), field(12, 'request')])
  const request = Buffer.concat([field(2, 40), field(12, 'request')])
  expect(total(null, [field(9, usage('a', 40)), field(9, request), field(9, linked)])).toBe(40)
  expect(
    total(null, [Buffer.concat([field(9, usage('a', 40)), retry(28, linked)]), field(9, request)])
  ).toBe(40)
})

it('counts equal meters on distinct successful and failed response IDs', () => {
  const win = usage('win', 4000)
  const first = usage('fail1', 4000)
  const second = usage('fail2', 3000)
  expect(
    total(Buffer.concat([field(4, win), retry(17, first), retry(17, second)]), [field(9, first)])
  ).toBe(11000)
})
