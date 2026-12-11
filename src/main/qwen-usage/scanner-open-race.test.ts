import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetQwenSessionCwdIndexCacheForTests } from './qwen-session-cwd-index'
import { scanQwenUsageFiles } from './scanner'

const openHook = vi.hoisted(() => {
  const hook: { current: ((path: string) => void) | null } = { current: null }
  return hook
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const open: typeof actual.open = async (path, ...rest) => {
    const handle = await actual.open(path, ...rest)
    openHook.current?.(String(path))
    return handle
  }
  return { ...actual, default: { ...actual, open }, open }
})

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-qwen-open-race-')))
  resetQwenSessionCwdIndexCacheForTests()
})

afterEach(() => {
  openHook.current = null
  rmSync(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'saves the identity of the file it read when a symlinked shard is retargeted mid-scan',
  async () => {
    const qwenHome = join(root, 'qwen-home')
    mkdirSync(join(qwenHome, 'usage'), { recursive: true })
    const shard = join(qwenHome, 'usage', 'token-usage-2025-09.jsonl')
    const targetFor = (name: string, inputTokens: number): string => {
      const target = join(root, `${name}.jsonl`)
      writeFileSync(
        target,
        `${JSON.stringify({ id: 'e', sessionId: 's', timestamp: '2025-09-01T00:00:00Z', inputTokens })}\n`
      )
      return target
    }
    const fileA = targetFor('a', 10)
    const fileB = targetFor('b', 90)
    symlinkSync(fileB, shard)
    const scan = (previous: Awaited<ReturnType<typeof scanQwenUsageFiles>> | null) =>
      scanQwenUsageFiles([], previous?.processedFiles ?? [], undefined, [qwenHome])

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
