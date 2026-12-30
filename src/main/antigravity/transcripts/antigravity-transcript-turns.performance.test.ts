// Guards #59348: at-rest Antigravity transcript reconciliation must read appended bytes from the
// last newline checkpoint and parse each JSONL line once instead of rereading from byte 0.

import { appendFile, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as SessionJsonObject from '../../ai-vault/parsing/session-json-object'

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

vi.mock('../../ai-vault/parsing/session-json-object', async (original) => {
  const actual = await original<typeof SessionJsonObject>()
  return { ...actual, parseJsonObject: vi.fn(actual.parseJsonObject) }
})

import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { revalidateAntigravitySourceStamp } from './antigravity-transcript-source-discovery'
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

async function read(filePath: string) {
  const signal = new AbortController().signal
  const base = {
    files: [filePath],
    isFullTranscript: true,
    isTopPriority: true,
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
