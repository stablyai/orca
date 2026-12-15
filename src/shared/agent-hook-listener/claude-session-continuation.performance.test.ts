import fs from 'node:fs'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaudeSessionContinuationTracker } from './claude-session-continuation'

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
})

it('keeps continuation reads asynchronous and at most four open files at 100 and 1000 panes', async () => {
  const dir = await files.mkdtemp(join(tmpdir(), 'orca-continuation-perf-'))
  const transcriptPath = join(dir, 'session.jsonl')
  await files.writeFile(transcriptPath, '{"type":"system"}\n'.repeat(4096))
  const session = {
    key: 'session_id' as const,
    id: '10000000-0000-0000-0000-000000000001',
    transcriptPath
  }
  const open = files.open
  let active = 0
  let maximum = 0
  let reads = 0
  vi.spyOn(files, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    maximum = Math.max(maximum, ++active)
    reads++
    const close = handle.close.bind(handle)
    handle.close = async () => {
      await close()
      active--
    }
    return handle
  })
  const synchronous = [
    vi.spyOn(fs, 'openSync'),
    vi.spyOn(fs, 'readSync'),
    vi.spyOn(fs, 'readFileSync'),
    vi.spyOn(fs, 'statSync')
  ]
  syncBuiltinESMExports()
  try {
    for (const panes of [100, 1000]) {
      maximum = 0
      reads = 0
      const results = await Promise.all(
        Array.from({ length: panes }, () => new ClaudeSessionContinuationTracker().resolve(session))
      )
      expect(results.every((result) => result === null)).toBe(true)
      expect(reads).toBe(panes)
      expect(maximum).toBeLessThanOrEqual(4)
      expect(active).toBe(0)
      for (const spy of synchronous) {
        expect(spy).not.toHaveBeenCalled()
      }
    }
  } finally {
    await files.rm(dir, { recursive: true, force: true })
  }
})
