import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as threadWriterLocks from '../shared-store/codex-thread-writer-locks'
import {
  createCodexWriterLockSweepState,
  isOpenInCodex,
  sweepStaleCodexWriterLocks
} from './codex-rollout-writer-lock'

let sweepCalls = 0
let holdCalls = 0

vi.mock('../shared-store/codex-thread-writer-locks', async (importOriginal) => {
  const real = await importOriginal<typeof threadWriterLocks>()
  return {
    ...real,
    sweepStaleThreadLocks: vi.fn(async () => {
      sweepCalls += 1
      return 'unavailable' as const
    }),
    holdsAnyThreadLock: vi.fn(async () => {
      holdCalls += 1
      return 'unavailable' as const
    })
  }
})

let root: string

afterEach(() => {
  sweepCalls = 0
  holdCalls = 0
  vi.restoreAllMocks()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('codex-rollout-writer-lock sweep state', () => {
  it('resolves missing lock helper once per sweep instead of retrying per candidate', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-lock-state-'))
    const home = join(root, 'codex')
    const locksDir = join(home, 'thread-writer-locks')
    mkdirSync(locksDir, { recursive: true })

    const stems: string[] = []
    for (let index = 1; index <= 20; index += 1) {
      const id = `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`
      writeFileSync(join(locksDir, `${id}.lock`), '')
      stems.push(`2026/11/01/rollout-2026-11-01T10-00-00-${id}`)
    }

    const sweepState = createCodexWriterLockSweepState()
    await sweepStaleCodexWriterLocks([home], stems, sweepState)

    const openResults: boolean[] = []
    for (const stem of stems) {
      openResults.push(await isOpenInCodex([home], stem, undefined, sweepState))
    }

    expect(sweepCalls).toBe(1)
    expect(holdCalls).toBe(0)
    expect(openResults.every(Boolean)).toBe(true)
  })
})
