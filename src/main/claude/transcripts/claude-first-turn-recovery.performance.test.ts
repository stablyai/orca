import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import {
  FIRST_PROMPT_UUID,
  prompt,
  relaunchAliasedFirstTurn,
  reply,
  turnEnded
} from './claude-first-turn-recovery.test-fixture'

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof fs>()
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) }
})
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fsPromises>()
  return { ...actual, open: vi.fn(actual.open) }
})

// Observe real worker I/O and parsing without replacing the transcript reader.
const banner = `(() => {
  const { workerData } = require('node:worker_threads')
  const counters = new Int32Array(workerData.counters)
  const fs = require('node:fs')
  const fsPromises = require('node:fs/promises')
  const open = fsPromises.open
  fsPromises.open = async function(path, ...args) {
    const file = await open(path, ...args)
    if (path === workerData.filePath) {
      Atomics.add(counters, 0, 1)
      const read = file.read.bind(file)
      file.read = async (...args) => {
        const result = await read(...args)
        Atomics.add(counters, 1, result.bytesRead)
        return result
      }
    }
    return file
  }
  const createReadStream = fs.createReadStream
  fs.createReadStream = function(path, ...args) {
    const stream = createReadStream(path, ...args)
    if (path === workerData.filePath) {
      Atomics.add(counters, 0, 1)
      stream.on('close', () => Atomics.add(counters, 1, stream.bytesRead))
    }
    return stream
  }
  const parse = JSON.parse
  JSON.parse = function(line, ...args) {
    if (typeof line === 'string' && line.includes('"probeFixture":true')) {
      Atomics.add(counters, 2, 1)
    }
    return parse(line, ...args)
  }
})()`

// #54526: an aliased prompt and no journaled reply force the no-hit path through a real relaunch.
it.each([256 * 1024, 2560 * 1024])(
  'recovers %i transcript bytes in one worker pass with zero main JSONL reads or parses',
  async (bytes) => {
    const padding = { type: 'progress', padding: '', probeFixture: true }
    const transcript = [
      padding,
      { ...prompt(FIRST_PROMPT_UUID, 3, 'Count to 5'), probeFixture: true },
      { ...reply('a1', FIRST_PROMPT_UUID, 4, '1 2 3 4 5', 'end_turn'), probeFixture: true },
      { ...turnEnded('d1', 'a1', 5), probeFixture: true }
    ]
    // Raw lines retain the prefix. Journal projection may re-encode already parsed prompt rows.
    const linePrefix = ' '
    const line = (row: Record<string, unknown>) => `${linePrefix}${JSON.stringify(row)}`
    const baseBytes = transcript.reduce((sum, row) => sum + Buffer.byteLength(line(row)) + 1, 0)
    padding.padding = 'x'.repeat(bytes - baseBytes)
    const transcriptLines = new Set(transcript.map(line))

    const counters = new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT)
    vi.mocked(fsPromises.open).mockClear()
    vi.mocked(fs.createReadStream).mockClear()
    const parse = vi.spyOn(JSON, 'parse')
    const relaunched = await relaunchAliasedFirstTurn(transcript, {
      instrumentation: { banner, counters },
      linePrefix
    })

    expect(relaunched.warnings).toEqual([])
    expect(relaunched.state).toBe('completed')
    expect(relaunched.replies).toEqual(['1 2 3 4 5'])
    const mainReads = [
      ...vi.mocked(fsPromises.open).mock.calls,
      ...vi.mocked(fs.createReadStream).mock.calls
    ]
    expect(
      mainReads.filter(([path]) => typeof path === 'string' && path.endsWith('.jsonl'))
    ).toHaveLength(0)
    expect(parse.mock.calls.filter(([value]) => transcriptLines.has(value))).toHaveLength(0)
    expect([...new Int32Array(counters)]).toEqual([1, bytes, 4])
  }
)
