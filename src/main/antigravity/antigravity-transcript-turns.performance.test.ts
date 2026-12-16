// Guards #59348: at-rest Antigravity transcript reconciliation must read appended bytes from the
// last newline checkpoint and parse each JSONL line once instead of rereading from byte 0.

import { appendFile, copyFile, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as SessionJsonObject from '../ai-vault/parsing/session-json-object'

let bytesReadByHandle = 0

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof FsPromises>()
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      const origRead = handle.read.bind(handle)
      Reflect.set(handle, 'read', async (...r: Parameters<FileHandle['read']>) => {
        const res = await origRead(...r)
        bytesReadByHandle += res.bytesRead
        return res
      })
      return handle
    })
  }
})

vi.mock('../ai-vault/parsing/session-json-object', async (original) => {
  const actual = await original<typeof SessionJsonObject>()
  return { ...actual, parseJsonObject: vi.fn(actual.parseJsonObject) }
})

import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { revalidateAntigravitySourceStamp } from './antigravity-transcript-source-discovery'
import {
  isCheckpointCurrentOnHandle,
  openTranscriptHandle,
  readCheckpointAnchorsOnHandle,
  type TranscriptCheckpoint,
  type TranscriptHandleGuard
} from './antigravity-transcript-turn-checkpoint'
import { createTranscriptOverlay } from './antigravity-transcript-turn-overlay'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-agy-turns-'))
  vi.clearAllMocks()
  bytesReadByHandle = 0
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const user = (step: number, text: string) =>
  `${JSON.stringify({ step_index: step, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${text}</USER_REQUEST>` })}\n`
const reply = (step: number, text: string) =>
  `${JSON.stringify({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', content: text })}\n`
const buildPrefix = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    i % 2 === 0 ? user(i, `prompt ${i} 中文`) : reply(i, `reply ${i} 🚀`)
  ).join('')
const prefix = buildPrefix(400)

async function read(filePath: string) {
  const signal = new AbortController().signal
  const base = {
    files: [filePath],
    isFullTranscript: true,
    selection: new Map(),
    cacheKey: filePath
  }
  const stamp = (await revalidateAntigravitySourceStamp({ ...base, stamp: '' }, signal))!
  return readAntigravityTranscriptTurns({
    source: { ...base, stamp },
    signal,
    check: () => {},
    yieldTurn: async () => {}
  })
}

async function coldRead(filePath: string) {
  const copy = join(dir, `cold-${Math.random()}.jsonl`)
  await copyFile(filePath, copy)
  return read(copy)
}

it.each([100, 1000])(
  'reads only appended bytes and parses each line once at %i lines, keeping cached turns isolated',
  async (lineCount) => {
    const filePath = join(dir, `transcript_${lineCount}.jsonl`)
    await writeFile(filePath, buildPrefix(lineCount))
    const first = await read(filePath)
    expect(first.ok).toBe(true)
    expect(parseJsonObject).toHaveBeenCalledTimes(lineCount)
    if (first.ok) {
      first.turns[1]!.assistants.length = 0
    }

    vi.mocked(parseJsonObject).mockClear()
    bytesReadByHandle = 0
    const delta = `${reply(1, 'rewritten reply')}${user(lineCount, 'next')}${reply(lineCount + 1, 'done')}`
    await appendFile(filePath, delta)
    const incremental = await read(filePath)
    expect(parseJsonObject).toHaveBeenCalledTimes(3)
    expect(bytesReadByHandle).toBeLessThan(16 * 1024)
    expect(incremental).toEqual(await coldRead(filePath))
    expect(incremental.ok && incremental.turns[0]?.assistants[0]?.fullText).toBe('rewritten reply')
    expect(incremental.ok && incremental.turns[1]?.assistants.length).toBe(1)
  }
)

it.each<[string, (p: string) => Promise<void>]>([
  [
    'equal-size rewrite',
    async (p) => {
      await writeFile(p, prefix.replace('prompt 200', 'prompt 999'))
      // Set a fixed mtime so coarse-tick filesystems (NTFS / Linux HZ=250) never flake.
      const fixed = new Date(1_700_000_000_000)
      await utimes(p, fixed, fixed)
    }
  ],
  [
    'truncation',
    (p) => writeFile(p, prefix.slice(0, prefix.indexOf(user(200, 'prompt 200 中文'))))
  ],
  [
    'in-place rewrite of last line with growth',
    (p) => writeFile(p, prefix.replace('reply 399', 'reply 777') + user(400, 'next'))
  ],
  [
    'atomic replace with growth',
    async (p) => {
      await writeFile(`${p}.tmp`, prefix.replace('prompt 200', 'prompt 999') + user(400, 'next'))
      await rename(`${p}.tmp`, p)
    }
  ]
])('rereads from byte 0 after %s', async (_name, rewrite) => {
  const filePath = join(dir, 'transcript_full.jsonl')
  await writeFile(filePath, prefix)
  await read(filePath)
  await rewrite(filePath)
  const result = await read(filePath)
  expect(result.ok).toBe(true)
  expect(result).toEqual(await coldRead(filePath))
})

it('preserves the newline checkpoint across unterminated trailing lines and recovers from partial writes', async () => {
  const filePath = join(dir, 'transcript_full.jsonl')
  await writeFile(filePath, prefix)
  expect((await read(filePath)).ok).toBe(true)

  await appendFile(filePath, user(400, 'no newline yet').slice(0, -1))
  const mid = await read(filePath)
  expect(mid.ok && mid.turns.at(-1)?.user?.fullText).toBe('no newline yet')

  vi.mocked(parseJsonObject).mockClear()
  await appendFile(filePath, `\n${reply(401, 'finished')}`)
  const resumed = await read(filePath)
  expect(parseJsonObject).toHaveBeenCalledTimes(2)
  expect(resumed).toEqual(await coldRead(filePath))

  const partial = user(402, 'split write')
  await appendFile(filePath, partial.slice(0, 20))
  expect(await read(filePath)).toEqual({ ok: false, reason: 'malformed' })
  vi.mocked(parseJsonObject).mockClear()
  await appendFile(filePath, partial.slice(20))
  const recovered = await read(filePath)
  expect(parseJsonObject).toHaveBeenCalledTimes(1)
  expect(recovered).toEqual(await coldRead(filePath))
})

it('validates Windows-style ino=0n files by birthtimeNs, byte anchors, and equal-size stamp', async () => {
  const filePath = join(dir, 'transcript_full.jsonl')
  await writeFile(filePath, prefix)
  const size = BigInt(Buffer.byteLength(prefix, 'utf8'))
  const zeroIno = { dev: 1n, ino: 0n, birthtimeNs: 0n, size }
  const signal = new AbortController().signal
  const withGuard = async <T>(fn: (g: TranscriptHandleGuard) => Promise<T>) => {
    const g = (await openTranscriptHandle(filePath, signal))!
    try {
      return await fn(g)
    } finally {
      await g.close()
    }
  }
  const check = (info: typeof zeroIno, c: TranscriptCheckpoint, stamp: string) =>
    withGuard((g) => isCheckpointCurrentOnHandle(g, info, c, stamp))
  const anchors = (await withGuard((g) => readCheckpointAnchorsOnHandle(g, zeroIno, Number(size))))!
  expect(anchors.fileId).toBeNull()
  const cp: TranscriptCheckpoint = {
    state: createTranscriptOverlay().base,
    offset: Number(size),
    stamp: `${size}:1:1:0`,
    ...anchors
  }
  expect(await check(zeroIno, cp, `${size}:2:2:0`)).toBe(false)

  // Equal-size, equal-stamp tail rewrite must still be caught by the 4 KiB tail anchor.
  await writeFile(filePath, prefix.replace('reply 399', 'reply 777'))
  expect(await check(zeroIno, cp, cp.stamp)).toBe(false)
  await writeFile(filePath, prefix)

  const extra = user(400, 'appended on win')
  await appendFile(filePath, extra)
  const grown = { ...zeroIno, size: size + BigInt(Buffer.byteLength(extra, 'utf8')) }
  expect(await check(grown, cp, `${grown.size}:3:3:0`)).toBe(true)

  const b1 = { ...grown, birthtimeNs: 100n }
  const birth = (await withGuard((g) => readCheckpointAnchorsOnHandle(g, b1, Number(grown.size))))!
  expect(birth.fileId).toBe('birth:1:100')
  const birthCp = { ...cp, offset: Number(grown.size), ...birth }
  expect(await check({ ...grown, birthtimeNs: 200n }, birthCp, `${grown.size}:3:3:0`)).toBe(false)

  await writeFile(filePath, prefix.replace('reply 399', 'reply 888') + extra)
  expect(await check(grown, cp, `${grown.size}:4:4:0`)).toBe(false)
})
