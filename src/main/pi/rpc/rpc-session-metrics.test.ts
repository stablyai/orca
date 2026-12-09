import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractPiStatsCost, readPiSessionStartedAt } from './rpc-session-metrics'

describe('extractPiStatsCost', () => {
  it('extracts non-negative finite session cost', () => {
    expect(extractPiStatsCost({ cost: 0.0185 }, 1000)).toEqual({
      totalUsd: 0.0185,
      capturedAt: 1000
    })
    expect(extractPiStatsCost({ cost: 0 }, 1000)).toEqual({
      totalUsd: 0,
      capturedAt: 1000
    })
  })

  it('ignores missing or invalid cost values', () => {
    expect(extractPiStatsCost({}, 1000)).toBeUndefined()
    expect(extractPiStatsCost({ cost: -1 }, 1000)).toBeUndefined()
    expect(extractPiStatsCost({ cost: '0.1' }, 1000)).toBeUndefined()
  })
})

describe('readPiSessionStartedAt', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
    dirs.length = 0
  })

  it('reads the session header timestamp from the first line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pi-metrics-'))
    dirs.push(dir)
    const file = join(dir, 'session.jsonl')
    await writeFile(
      file,
      '{"type":"session","id":"abc","timestamp":"2026-01-01T00:00:00Z"}\n{"type":"message"}\n'
    )
    expect(await readPiSessionStartedAt(file)).toBe(1767225600000)
  })
})
