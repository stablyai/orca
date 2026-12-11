import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildQwenSessionCwdIndex,
  resetQwenSessionCwdIndexCacheForTests
} from './qwen-session-cwd-index'
import { scanQwenUsageFiles } from './scanner'

type OpenHook = (path: string, handle: FsPromises.FileHandle) => void

const openHook = vi.hoisted(() => {
  const hook: { current: OpenHook | null } = { current: null }
  return hook
})
const statHook = vi.hoisted(() => {
  const hook: { current: ((path: string) => void) | null } = { current: null }
  return hook
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const open: typeof actual.open = async (path, ...rest) => {
    const handle = await actual.open(path, ...rest)
    openHook.current?.(String(path), handle)
    return handle
  }
  const stat = (async (path: Parameters<typeof actual.stat>[0], options?: { bigint?: boolean }) => {
    const stats = await actual.stat(path, options)
    statHook.current?.(String(path))
    return stats
  }) satisfies (...args: Parameters<typeof actual.stat>) => Promise<unknown>
  return { ...actual, default: { ...actual, open, stat }, open, stat }
})

let root: string
let qwenHome: string
let shard: string

const row = (id: string, inputTokens: number): string =>
  `${JSON.stringify({ id, sessionId: 's', timestamp: '2025-09-01T00:00:00Z', inputTokens })}\n`
const scan = (previous: Awaited<ReturnType<typeof scanQwenUsageFiles>> | null) =>
  scanQwenUsageFiles([], previous?.processedFiles ?? [], undefined, [qwenHome])
const total = (result: Awaited<ReturnType<typeof scanQwenUsageFiles>>): number =>
  result.sessions.reduce((sum, session) => sum + session.totalTokens, 0)

/** Run `write` after each shard read, before the descriptor's closing stat checks for changes. */
function writeDuringEveryRead(write: () => void): void {
  openHook.current = (path, handle) => {
    if (path !== shard) {
      return
    }
    const realStat = handle.stat.bind(handle)
    let calls = 0
    Reflect.set(handle, 'stat', async (options: { bigint: true }) => {
      if (++calls === 2) {
        write()
      }
      return realStat(options)
    })
  }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-qwen-open-race-')))
  qwenHome = join(root, 'qwen-home')
  mkdirSync(join(qwenHome, 'usage'), { recursive: true })
  shard = join(qwenHome, 'usage', 'token-usage-2025-09.jsonl')
  resetQwenSessionCwdIndexCacheForTests()
})

afterEach(() => {
  openHook.current = null
  statHook.current = null
  rmSync(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'saves the identity of the file it read when a symlinked shard is retargeted mid-scan',
  async () => {
    const fileA = join(root, 'a.jsonl')
    const fileB = join(root, 'b.jsonl')
    writeFileSync(fileA, row('e', 10))
    writeFileSync(fileB, row('e', 90))
    symlinkSync(fileB, shard)

    // The descriptor reads B; before any stat is saved the path already points back at A.
    openHook.current = (path) => {
      if (path === shard) {
        openHook.current = null
        rmSync(shard)
        symlinkSync(fileA, shard)
      }
    }
    const raced = await scan(null)
    expect(raced.sessions[0]?.totalTokens).toBe(90)

    const warm = await scan(raced)
    expect(warm.sessions[0]?.totalTokens).toBe(10)
  }
)

it('counts the opening prefix of a shard that is appended to during every read', async () => {
  writeFileSync(shard, row('base', 30))
  let appended = 0
  writeDuringEveryRead(() => appendFileSync(shard, row(`busy-${++appended}`, 1)))
  const cold = await scan(null)
  expect(total(cold)).toBe(30)

  appendFileSync(shard, row('before-warm', 5))
  const warm = await scan(cold)
  expect(total(warm)).toBe(30 + appended - 1 + 5)

  openHook.current = null
  const quiet = await scan(warm)
  expect(total(quiet)).toBe(30 + appended + 5)
  expect(total(await scan(null))).toBe(total(quiet))
})

it('fails the scan instead of omitting a shard rewritten during every read', async () => {
  writeFileSync(shard, row('base', 30))
  let rewrites = 0
  writeDuringEveryRead(() => writeFileSync(shard, `${row('base', 40 + ++rewrites)}${row('x', 1)}`))
  await expect(scan(null)).rejects.toThrow(/kept changing/)
})

it.skipIf(process.platform === 'win32')(
  'does not memoize a cwd hint that was swapped between its stat and its read',
  async () => {
    const usageRecord = join(qwenHome, 'usage_record.jsonl')
    const hintFor = (name: string): string => {
      const target = join(root, `${name}-record.jsonl`)
      writeFileSync(target, `${JSON.stringify({ sessionId: 's', cwd: `/repo/${name}` })}\n`)
      return target
    }
    const hintA = hintFor('a')
    const hintB = hintFor('b')
    const pointAt = (target: string) => {
      rmSync(usageRecord, { force: true })
      symlinkSync(target, usageRecord)
    }
    pointAt(hintA)
    // Stat sees A, the read sees B, and the path points back at A afterwards.
    statHook.current = (path) => {
      if (path === usageRecord) {
        statHook.current = null
        pointAt(hintB)
      }
    }
    openHook.current = (path) => {
      if (path === usageRecord) {
        openHook.current = null
        pointAt(hintA)
      }
    }
    expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.get('s')).toBe('/repo/b')
    expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.get('s')).toBe('/repo/a')
  }
)
