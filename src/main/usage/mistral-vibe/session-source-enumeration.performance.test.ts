import { lstat, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslGatedDirectoryNames } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsProcessOperations } from '../../native-chat/transcript-filesystem/process/wsl-transcript-fs-process-operations'
import { readVibeSessionReadings } from './session-readings'

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 6, 1) }))
afterEach(() => vi.useRealTimers())

const yielded = vi.hoisted(() => ({ entries: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    lstat: vi.fn(fs.lstat),
    opendir: async (...args: Parameters<typeof fs.opendir>) => {
      const dir = await fs.opendir(...args)
      return {
        async *[Symbol.asyncIterator]() {
          for await (const entry of dir) {
            yielded.entries++
            yield entry
          }
        }
      }
    }
  }
})

// PR #62274 validated a private projection by visiting every archived generation.
it('validates a warm private projection without visiting obsolete generations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vibe-selected-'))
  const store = join(root, 'logs', 'session', 'unified', 's')
  const generation = '0000000000000002'
  const selected = join(store, 'generations', generation)
  const obsolete = join(store, 'generations', '0000000000000001')
  const projection = join(selected, 'projection-state.json')
  const write = (tokens: number) =>
    writeFile(
      projection,
      JSON.stringify({
        session_id: 's',
        session_api: { agent_config: { workdir: root } },
        snapshot: {
          session: {
            id: 's',
            createdAt: 1000,
            updatedAt: 2000,
            tokenUsage: { inputTokens: tokens, outputTokens: 0 }
          }
        }
      })
    )
  const scan = async () =>
    (await readVibeSessionReadings([root], undefined, root)).readings.get('s')?.event.totalTokens
  try {
    await mkdir(selected, { recursive: true })
    await mkdir(obsolete)
    await writeFile(
      join(store, 'CURRENT'),
      JSON.stringify({
        store_format: 'mistral.vibe.unified-session-store/v1',
        session_id: 's',
        generation
      })
    )
    await write(12)
    for (let batch = 0; batch < 16; batch++) {
      await Promise.all(
        Array.from({ length: 64 }, (_, index) =>
          writeFile(join(obsolete, String(batch * 64 + index)), '')
        )
      )
    }
    expect(await scan()).toBe(12)
    vi.mocked(lstat).mockClear()
    yielded.entries = 0
    expect(await scan()).toBe(12)
    const calls = vi.mocked(lstat).mock.calls.map(([path]) => String(path))
    expect(calls.filter((path) => path === projection)).toHaveLength(1)
    expect(
      calls.filter((path) => path === obsolete || path.startsWith(obsolete + sep))
    ).toHaveLength(0)
    expect(yielded.entries).toBe(0)
    const before = await stat(projection)
    await write(18)
    await utimes(projection, before.atime, before.mtime)
    expect(await scan()).toBe(18)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// PR #62274 materialized the entire listing before the revision walk could enforce its budget.
it('stops local and WSL helper listings at the first excess name', async () => {
  const path = await mkdtemp(join(tmpdir(), 'vibe-entry-budget-'))
  try {
    await Promise.all(Array.from({ length: 64 }, (_, i) => writeFile(join(path, String(i)), '')))
    yielded.entries = 0
    expect(await wslGatedDirectoryNames(path, 3, 'scan')).toBeNull()
    expect(yielded.entries).toBe(4)
    yielded.entries = 0
    const helper = new WslTranscriptFsProcessOperations()
    expect(
      await helper.execute({ id: 1, operation: 'bounded-directory-names', path, limit: 3 })
    ).toBeNull()
    expect(yielded.entries).toBe(4)
    expect(await wslGatedDirectoryNames(path, 64, 'scan')).toHaveLength(64)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})
